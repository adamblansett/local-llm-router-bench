import { describe, expect, it } from 'vitest';
import {
  createLlmRouter,
  LlmRouterError,
  MockBenchmarkProvider,
} from '../src/index.js';

describe('createLlmRouter policies and fallback triggers', () => {
  it('routes to the lowest-cost provider under cost-first policy', async () => {
    const expensiveHosted = new MockBenchmarkProvider({
      id: 'hosted-pro',
      kind: 'hosted',
      model: 'gpt-4o',
      latencyMs: 90,
      pricing: { inputCostPer1MTokensUsd: 2.5, outputCostPer1MTokensUsd: 10 },
    });
    const cheapLocal = new MockBenchmarkProvider({
      id: 'local-mini',
      kind: 'local',
      model: 'qwen2.5:7b',
      latencyMs: 180,
      pricing: { hourlyHardwareCostUsd: 0.36 },
    });

    const router = createLlmRouter({
      providers: [expensiveHosted, cheapLocal],
      policy: 'cost-first',
    });

    const res = await router.generate('Summarize service outage');
    expect(res.selectedProviderId).toBe('local-mini');
    expect(res.fallbackUsed).toBe(false);
    expect(res.attempts).toHaveLength(1);
  });

  it('routes by latency hints and observed EWMA latency under latency-first policy', async () => {
    const slowLocal = new MockBenchmarkProvider({
      id: 'slow-local',
      kind: 'local',
      model: 'llama3.1:70b',
      latencyMs: 420,
    });
    const fastHosted = new MockBenchmarkProvider({
      id: 'fast-hosted',
      kind: 'hosted',
      model: 'gpt-4o-mini',
      latencyMs: 55,
    });

    const hintedRouter = createLlmRouter({
      providers: [slowLocal, fastHosted],
      policy: 'latency-first',
      latencyHintsMs: { 'slow-local': 400, 'fast-hosted': 60 },
    });

    const hintedRes = await hintedRouter.generate('Ping');
    expect(hintedRes.selectedProviderId).toBe('fast-hosted');

    // Without hints, router probes untried providers first, then locks onto fastest observed.
    const adaptiveRouter = createLlmRouter({
      providers: [slowLocal, fastHosted],
      policy: 'latency-first',
    });

    const first = await adaptiveRouter.generate('Call 1');
    const second = await adaptiveRouter.generate('Call 2');
    const third = await adaptiveRouter.generate('Call 3');

    expect(first.selectedProviderId).toBe('slow-local');
    expect(second.selectedProviderId).toBe('fast-hosted');
    expect(third.selectedProviderId).toBe('fast-hosted');
  });

  it('uses local model first when healthy under local-with-hosted-fallback', async () => {
    const local = new MockBenchmarkProvider({
      id: 'local-ok',
      kind: 'local',
      model: 'qwen2.5:7b',
      latencyMs: 110,
      responseKeys: ['summary', 'severity'],
    });
    const hosted = new MockBenchmarkProvider({
      id: 'hosted-backup',
      kind: 'hosted',
      model: 'gpt-4o-mini',
      latencyMs: 200,
      responseKeys: ['summary', 'severity'],
    });

    const router = createLlmRouter({
      providers: [hosted, local], // hosted listed first, policy must still prefer local
      policy: 'local-with-hosted-fallback',
      fallback: {
        maxLatencyMs: 250,
        requiredKeys: ['summary', 'severity'],
      },
    });

    const res = await router.generate('Triage incident');
    expect(res.selectedProviderId).toBe('local-ok');
    expect(res.fallbackUsed).toBe(false);
    expect(res.attempts[0]?.status).toBe('success');
  });

  it('falls back from local to hosted when local throws an error', async () => {
    const failingLocal = new MockBenchmarkProvider({
      id: 'local-down',
      kind: 'local',
      model: 'qwen2.5:7b',
      errorRate: 1,
      errorMessage: 'Ollama connection refused',
    });
    const hosted = new MockBenchmarkProvider({
      id: 'hosted-fallback',
      kind: 'hosted',
      model: 'gpt-4o-mini',
      latencyMs: 140,
    });

    const router = createLlmRouter({
      providers: [failingLocal, hosted],
      policy: 'local-with-hosted-fallback',
    });

    const res = await router.generate('Classify ticket');
    expect(res.selectedProviderId).toBe('hosted-fallback');
    expect(res.fallbackUsed).toBe(true);
    expect(res.attempts).toHaveLength(2);
    expect(res.attempts[0]?.status).toBe('error');
    expect(res.attempts[0]?.reason).toContain('Ollama connection refused');
    expect(res.attempts[1]?.status).toBe('success');
  });

  it('falls back from local to hosted when local exceeds maxLatencyMs', async () => {
    const slowLocal = new MockBenchmarkProvider({
      id: 'local-slow',
      kind: 'local',
      model: 'llama3.1:70b',
      latencyMs: 650,
    });
    const hosted = new MockBenchmarkProvider({
      id: 'hosted-fast',
      kind: 'hosted',
      model: 'gpt-4o-mini',
      latencyMs: 120,
    });

    const router = createLlmRouter({
      providers: [slowLocal, hosted],
      policy: 'local-with-hosted-fallback',
      fallback: { maxLatencyMs: 300 },
    });

    const res = await router.generate('Extract metadata');
    expect(res.selectedProviderId).toBe('hosted-fast');
    expect(res.fallbackUsed).toBe(true);
    expect(res.attempts[0]?.status).toBe('rejected_latency');
    expect(res.attempts[1]?.status).toBe('success');
  });

  it('falls back from local to hosted when local produces invalid structured JSON', async () => {
    const badJsonLocal = new MockBenchmarkProvider({
      id: 'local-bad-json',
      kind: 'local',
      model: 'llama3.2:3b',
      latencyMs: 75,
      responses: ['{"summary":"missing tags key"}'],
    });
    const hosted = new MockBenchmarkProvider({
      id: 'hosted-valid-json',
      kind: 'hosted',
      model: 'gpt-4o-mini',
      latencyMs: 150,
      responseKeys: ['summary', 'tags'],
    });

    const router = createLlmRouter({
      providers: [badJsonLocal, hosted],
      policy: 'local-with-hosted-fallback',
      fallback: {
        requireValidJson: true,
        requiredKeys: ['summary', 'tags'],
      },
    });

    const res = await router.generate('Generate tags');
    expect(res.selectedProviderId).toBe('hosted-valid-json');
    expect(res.fallbackUsed).toBe(true);
    expect(res.attempts[0]?.status).toBe('rejected_json');
    expect(res.attempts[0]?.reason).toContain('tags');
    expect(router.getStats().fallbackCount).toBe(1);
  });

  it('throws LlmRouterError with attempt history when all providers fail', async () => {
    const local = new MockBenchmarkProvider({
      id: 'local-err',
      kind: 'local',
      model: 'qwen2.5:7b',
      errorRate: 1,
    });
    const hosted = new MockBenchmarkProvider({
      id: 'hosted-err',
      kind: 'hosted',
      model: 'gpt-4o-mini',
      errorRate: 1,
    });

    const router = createLlmRouter({
      providers: [local, hosted],
      policy: 'local-with-hosted-fallback',
    });

    await expect(router.generate('Test')).rejects.toThrow(LlmRouterError);

    try {
      await router.generate('Test again');
    } catch (err) {
      expect(err).toBeInstanceOf(LlmRouterError);
      const routerErr = err as LlmRouterError;
      expect(routerErr.attempts).toHaveLength(2);
      expect(router.getStats().totalRequests).toBe(2);
    }
  });
});

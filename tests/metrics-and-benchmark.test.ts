import { describe, expect, it } from 'vitest';
import {
  estimateRequestCostUsd,
  formatBenchmarkJson,
  formatBenchmarkMarkdown,
  MockBenchmarkProvider,
  percentile,
  runBenchmark,
  validateStructuredJson,
} from '../src/index.js';

describe('benchmark metrics', () => {
  it('computes linear-interpolated p50, p95, and p99 percentiles accurately', () => {
    const samples = [50, 10, 40, 20, 30];
    expect(percentile(samples, 50)).toBe(30);
    expect(percentile(samples, 95)).toBe(48);
    expect(percentile(samples, 99)).toBe(49.6);
    expect(percentile([], 95)).toBe(0);
    expect(percentile([42], 99)).toBe(42);
    expect(() => percentile(samples, 101)).toThrow(RangeError);
  });

  it('computes amortized local GPU cost and hosted token cost accurately', () => {
    // 1800ms at $1.00/hr => (1800 / 3_600_000) * 1.00 = 0.0005 USD
    const localCost = estimateRequestCostUsd({
      kind: 'local',
      latencyMs: 1800,
      inputTokens: 100,
      outputTokens: 50,
      pricing: { hourlyHardwareCostUsd: 1.0 },
    });
    expect(localCost).toBeCloseTo(0.0005, 8);

    // 1000 input @ $3/1M + 500 output @ $15/1M => 0.003 + 0.0075 = 0.0105 USD
    const hostedCost = estimateRequestCostUsd({
      kind: 'hosted',
      latencyMs: 250,
      inputTokens: 1000,
      outputTokens: 500,
      pricing: {
        inputCostPer1MTokensUsd: 3,
        outputCostPer1MTokensUsd: 15,
      },
    });
    expect(hostedCost).toBeCloseTo(0.0105, 8);
  });

  it('validates structured JSON syntax and requiredKeys strictly', () => {
    expect(
      validateStructuredJson('{"summary":"ok","confidence":0.9}', ['summary', 'confidence']),
    ).toEqual({
      valid: true,
      parsed: { summary: 'ok', confidence: 0.9 },
      missingKeys: [],
    });

    const missing = validateStructuredJson('{"summary":"ok"}', ['summary', 'confidence']);
    expect(missing.valid).toBe(false);
    expect(missing.missingKeys).toEqual(['confidence']);

    const arrayPayload = validateStructuredJson('["summary"]', ['summary']);
    expect(arrayPayload.valid).toBe(false);
    expect(arrayPayload.error).toContain('JSON object');

    const malformed = validateStructuredJson('{broken', ['summary']);
    expect(malformed.valid).toBe(false);
    expect(malformed.missingKeys).toEqual(['summary']);
  });
});

describe('runBenchmark and report formatters', () => {
  it('aggregates percentiles, throughput, JSON adherence, cost/1k, and winners', async () => {
    const local = new MockBenchmarkProvider({
      id: 'local-fast',
      kind: 'local',
      model: 'qwen2.5:7b',
      latenciesMs: [80, 100, 120, 90, 110],
      tokensPerSec: 80,
      jsonValidityRate: 0.8,
      responseKeys: ['summary', 'confidence'],
      pricing: { hourlyHardwareCostUsd: 0.36 },
    });

    const hosted = new MockBenchmarkProvider({
      id: 'hosted-accurate',
      kind: 'hosted',
      model: 'gpt-4o-mini',
      latenciesMs: [200, 220, 240, 210, 230],
      tokensPerSec: 95,
      jsonValidityRate: 1,
      responseKeys: ['summary', 'confidence'],
      pricing: { inputCostPer1MTokensUsd: 0.15, outputCostPer1MTokensUsd: 0.6 },
    });

    const report = await runBenchmark(
      [local, hosted],
      ['p1', 'p2', 'p3', 'p4', 'p5'],
      {
        requiredKeys: ['summary', 'confidence'],
        now: () => new Date('2026-12-08T12:00:00.000Z'),
      },
    );

    expect(report.timestamp).toBe('2026-12-08T12:00:00.000Z');
    expect(report.promptCount).toBe(5);
    expect(report.fastestP95ProviderId).toBe('local-fast');
    expect(report.cheapestProviderId).toBe('local-fast');
    expect(report.highestJsonAdherenceProviderId).toBe('hosted-accurate');

    const localSummary = report.providers[0];
    expect(localSummary?.latencyMs.p50).toBe(100);
    expect(localSummary?.latencyMs.p95).toBe(118);
    expect(localSummary?.jsonAdherencePct).toBe(80);
    // Mean latency 100ms at $0.36/hr => $0.00001/req => $0.01 per 1k requests
    expect(localSummary?.estimatedCostPer1kRequestsUsd).toBeCloseTo(0.01, 4);

    const md = formatBenchmarkMarkdown(report);
    expect(md).toContain('# Local vs. Hosted LLM Benchmark Report');
    expect(md).toContain('| local-fast | local | qwen2.5:7b |');
    expect(md).toContain('| hosted-accurate | hosted | gpt-4o-mini |');

    const jsonText = formatBenchmarkJson(report, false);
    const parsed = JSON.parse(jsonText) as { promptCount: number };
    expect(parsed.promptCount).toBe(5);
  });

  it('records failed samples without aborting the benchmark run', async () => {
    const flaky = new MockBenchmarkProvider({
      id: 'flaky-local',
      kind: 'local',
      model: 'llama3.2:3b',
      latencyMs: 100,
      failOnCallIndices: [1],
      responseKeys: ['summary'],
    });

    const report = await runBenchmark([flaky], ['a', 'b', 'c'], {
      requiredKeys: ['summary'],
    });

    const summary = report.providers[0];
    expect(summary?.totalRequests).toBe(3);
    expect(summary?.successfulRequests).toBe(2);
    expect(summary?.failedRequests).toBe(1);
    expect(summary?.errorRatePct).toBeCloseTo(33.33, 2);
    expect(summary?.jsonAdherencePct).toBeCloseTo(66.67, 2);
    expect(summary?.samples[1]?.ok).toBe(false);
    expect(summary?.samples[1]?.error).toContain('Simulated provider failure');
  });
});

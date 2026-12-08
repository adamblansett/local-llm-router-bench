import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MockBenchmarkProvider,
  OllamaProvider,
  OpenAiCompatibleProvider,
  runCli,
  type FetchLike,
} from '../src/index.js';

describe('providers (mock, ollama, openai-compatible)', () => {
  it('MockBenchmarkProvider produces deterministic rates and supports reset()', async () => {
    const provider = new MockBenchmarkProvider({
      id: 'mock-det',
      model: 'qwen2.5:7b',
      latenciesMs: [100, 200],
      jsonValidityRate: 0.5,
      failOnCallIndices: [2],
      responseKeys: ['answer'],
    });

    const first = await provider.generate('p1');
    const second = await provider.generate('p2');
    expect(first.latencyMs).toBe(100);
    expect(second.latencyMs).toBe(200);
    // Bresenham pattern at 0.5: index 0 -> false, index 1 -> true
    expect(() => JSON.parse(first.text)).toThrow();
    expect(JSON.parse(second.text)).toHaveProperty('answer');

    await expect(provider.generate('p3')).rejects.toThrow('Simulated provider failure');

    provider.reset();
    const afterReset = await provider.generate('p1');
    expect(afterReset.latencyMs).toBe(100);
  });

  it('OllamaProvider formats /api/generate requests and computes tokens/sec via injectable fetch', async () => {
    let capturedUrl = '';
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: FetchLike = async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          response: '{"ok":true}',
          prompt_eval_count: 18,
          eval_count: 40,
          eval_duration: 500_000_000, // 0.5s -> 80 tok/s
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const ollama = new OllamaProvider({
      id: 'local-ollama',
      model: 'qwen2.5:7b',
      baseUrl: 'http://127.0.0.1:11434/',
      fetch: mockFetch,
    });

    const result = await ollama.generate('Return ok json', {
      systemPrompt: 'Be concise',
      jsonMode: true,
      temperature: 0.1,
      maxTokens: 128,
    });

    expect(capturedUrl).toBe('http://127.0.0.1:11434/api/generate');
    expect(capturedBody.model).toBe('qwen2.5:7b');
    expect(capturedBody.format).toBe('json');
    expect(capturedBody.system).toBe('Be concise');
    expect(result.text).toBe('{"ok":true}');
    expect(result.inputTokens).toBe(18);
    expect(result.outputTokens).toBe(40);
    expect(result.tokensPerSec).toBe(80);
  });

  it('OpenAiCompatibleProvider sends auth headers, response_format, and throws on HTTP error', async () => {
    let capturedUrl = '';
    let capturedAuth = '';
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: FetchLike = async (input, init) => {
      capturedUrl = String(input);
      const headers = init?.headers as Record<string, string>;
      capturedAuth = headers.authorization ?? '';
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;

      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"status":"healthy"}' } }],
          usage: { prompt_tokens: 24, completion_tokens: 12 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const openai = new OpenAiCompatibleProvider({
      id: 'openai-mini',
      model: 'gpt-4o-mini',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'test-key-123',
      fetch: mockFetch,
    });

    const result = await openai.generate('Health check', {
      jsonMode: true,
      temperature: 0,
    });

    expect(capturedUrl).toBe('https://api.openai.com/v1/chat/completions');
    expect(capturedAuth).toBe('Bearer test-key-123');
    expect(capturedBody.response_format).toEqual({ type: 'json_object' });
    expect(result.inputTokens).toBe(24);
    expect(result.outputTokens).toBe(12);
    expect(result.text).toBe('{"status":"healthy"}');

    const errorProvider = new OpenAiCompatibleProvider({
      model: 'gpt-4o-mini',
      fetch: async () =>
        new Response('rate limit exceeded', { status: 429, statusText: 'Too Many Requests' }),
    });
    await expect(errorProvider.generate('Ping')).rejects.toThrow('429');
  });
});

describe('CLI runCli', () => {
  it('runs fixtures/offline-bench.json and outputs valid JSON and Markdown reports', async () => {
    const fixturePath = path.resolve(process.cwd(), 'fixtures/offline-bench.json');

    let jsonOut = '';
    let jsonErr = '';
    const jsonCode = await runCli(['run', '--config', fixturePath, '--format', 'json'], {
      stdout: (text) => {
        jsonOut += text;
      },
      stderr: (text) => {
        jsonErr += text;
      },
    });

    expect(jsonCode).toBe(0);
    expect(jsonErr).toBe('');
    const report = JSON.parse(jsonOut) as {
      promptCount: number;
      providers: Array<{ providerId: string }>;
    };
    expect(report.promptCount).toBe(5);
    expect(report.providers.map((p) => p.providerId)).toEqual([
      'local-qwen-7b',
      'local-llama-3b',
      'hosted-gpt-4o-mini',
    ]);

    let mdOut = '';
    const mdCode = await runCli(['run', '--config', fixturePath, '--format', 'markdown'], {
      stdout: (text) => {
        mdOut += text;
      },
      stderr: () => {},
    });
    expect(mdCode).toBe(0);
    expect(mdOut).toContain('# Local vs. Hosted LLM Benchmark Report');
    expect(mdOut).toContain('| local-qwen-7b |');
  });

  it('supports ollama and openai-compatible configs via injected fetch and handles CLI errors', async () => {
    const configJson = JSON.stringify({
      requiredKeys: ['answer'],
      prompts: ['Explain local routing'],
      providers: [
        { kind: 'ollama', id: 'local-o', model: 'qwen2.5:7b' },
        { kind: 'openai-compatible', id: 'remote-o', model: 'gpt-4o-mini', apiKeyEnv: 'OPENAI_KEY' },
      ],
    });

    let stdout = '';
    const exitCode = await runCli(['run', '--config', 'virtual.json', '--format', 'json'], {
      stdout: (t) => {
        stdout += t;
      },
      stderr: () => {},
      readFile: async () => configJson,
      env: { OPENAI_KEY: 'secret-from-env' },
      fetch: async (input) => {
        const url = String(input);
        if (url.includes('/api/generate')) {
          return new Response(
            JSON.stringify({ response: '{"answer":"local"}', prompt_eval_count: 5, eval_count: 4 }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"answer":"hosted"}' } }],
            usage: { prompt_tokens: 5, completion_tokens: 4 },
          }),
          { status: 200 },
        );
      },
    });

    expect(exitCode).toBe(0);
    const parsed = JSON.parse(stdout) as { providers: Array<{ jsonAdherencePct: number }> };
    expect(parsed.providers[0]?.jsonAdherencePct).toBe(100);
    expect(parsed.providers[1]?.jsonAdherencePct).toBe(100);

    let errText = '';
    const badCode = await runCli(['run', '--format', 'yaml'], {
      stdout: () => {},
      stderr: (t) => {
        errText += t;
      },
    });
    expect(badCode).toBe(1);
    expect(errText).toContain('Invalid --format');

    let helpText = '';
    const helpCode = await runCli(['--help'], {
      stdout: (t) => {
        helpText += t;
      },
      stderr: () => {},
    });
    expect(helpCode).toBe(0);
    expect(helpText).toContain('llm-router-bench run --config');
    expect(helpText).toContain('llm-router-bench breakeven --gpu-hourly');
  });

  it('supports --format csv on run subcommand', async () => {
    const fixturePath = path.resolve(process.cwd(), 'fixtures/offline-bench.json');
    let csvOut = '';
    let csvErr = '';

    const exitCode = await runCli(['run', '--config', fixturePath, '--format', 'csv'], {
      stdout: (t) => {
        csvOut += t;
      },
      stderr: (t) => {
        csvErr += t;
      },
    });

    expect(exitCode).toBe(0);
    expect(csvErr).toBe('');
    const lines = csvOut.trim().split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('providerId,kind,model,');
    expect(lines[1]).toContain('local-qwen-7b,local,qwen2.5:7b-instruct,');
    expect(lines[2]).toContain('local-llama-3b,local,llama3.2:3b,');
    expect(lines[3]).toContain('hosted-gpt-4o-mini,hosted,gpt-4o-mini,');
  });

  it('executes breakeven subcommand in json and markdown formats', async () => {
    let jsonOut = '';
    let jsonErr = '';
    const jsonCode = await runCli(
      [
        'breakeven',
        '--gpu-hourly',
        '0.45',
        '--rps',
        '5',
        '--hosted-per-1k',
        '0.5',
        '--utilization',
        '0.5',
        '--format',
        'json',
      ],
      {
        stdout: (t) => {
          jsonOut += t;
        },
        stderr: (t) => {
          jsonErr += t;
        },
      },
    );

    expect(jsonCode).toBe(0);
    expect(jsonErr).toBe('');
    const parsed = JSON.parse(jsonOut) as {
      monthlyFixedCostUsd: number;
      localCapacityRequestsPerMonth: number;
      localEffectiveCostPer1kAtCapacityUsd: number;
      breakEvenRequestsPerMonth: number | null;
      projectedMonthlySavingsAtCapacityUsd: number;
      verdict: string;
    };
    expect(parsed).toEqual({
      monthlyFixedCostUsd: 328.5,
      localCapacityRequestsPerMonth: 6_570_000,
      localEffectiveCostPer1kAtCapacityUsd: 0.05,
      breakEvenRequestsPerMonth: 657_000,
      projectedMonthlySavingsAtCapacityUsd: 2956.5,
      verdict: 'local-cheaper-above-breakeven',
    });

    let mdOut = '';
    const mdCode = await runCli(
      [
        'breakeven',
        '--gpu-hourly=4.0',
        '--rps=0.5',
        '--hosted-per-1k=0.5',
        '--hours-per-month=720',
      ],
      {
        stdout: (t) => {
          mdOut += t;
        },
        stderr: () => {},
      },
    );
    expect(mdCode).toBe(0);
    expect(mdOut).toContain('# Local GPU vs. Hosted API Break-Even Analysis');
    expect(mdOut).toContain('hosted-always-cheaper');
    expect(mdOut).toContain('n/a (hosted always cheaper)');
  });

  it('rejects invalid breakeven CLI arguments cleanly', async () => {
    const cases: Array<{ args: string[]; expectedErr: string }> = [
      {
        args: ['breakeven', '--rps', '5', '--hosted-per-1k', '0.5'],
        expectedErr: 'Missing required --gpu-hourly',
      },
      {
        args: ['breakeven', '--gpu-hourly', 'abc', '--rps', '5', '--hosted-per-1k', '0.5'],
        expectedErr: 'Invalid numeric value for --gpu-hourly',
      },
      {
        args: [
          'breakeven',
          '--gpu-hourly',
          '0.45',
          '--rps',
          '5',
          '--hosted-per-1k',
          '0.5',
          '--format',
          'csv',
        ],
        expectedErr: 'Expected "markdown" or "json"',
      },
      {
        args: [
          'breakeven',
          '--gpu-hourly',
          '0.45',
          '--rps',
          '5',
          '--hosted-per-1k',
          '0.5',
          '--utilization',
          '1.5',
        ],
        expectedErr: 'utilizationFactor must be a finite number in (0, 1]',
      },
    ];

    for (const testCase of cases) {
      let errOut = '';
      const code = await runCli(testCase.args, {
        stdout: () => {},
        stderr: (t) => {
          errOut += t;
        },
      });
      expect(code).toBe(1);
      expect(errOut).toContain(testCase.expectedErr);
    }
  });
});

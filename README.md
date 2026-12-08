# @adamblansett/local-llm-router-bench

Zero-dependency TypeScript library and CLI (`llm-router-bench`) for benchmarking local vs. hosted LLMs and routing requests with automatic quality, latency, and error fallbacks.

- **Zero runtime dependencies** — uses native `fetch` and standard Node 20+ APIs.
- **Benchmarking** — measures `p50` / `p95` / `p99` latency, throughput (`tokensPerSec`), structured-JSON schema adherence (`requiredKeys` + `JSON.parse`), and cost per 1,000 requests (amortized local GPU hourly cost vs. hosted per-1M-token pricing).
- **Policy-driven Router** — `cost-first`, `latency-first`, and `local-with-hosted-fallback` (tries local first and transparently falls back to hosted if local fails, exceeds `maxLatencyMs`, or emits invalid structured JSON).
- **Offline-ready** — ships with `MockBenchmarkProvider` and `fixtures/offline-bench.json` for deterministic CI and local dry runs.

## 60-Second Quickstart

```bash
npm install @adamblansett/local-llm-router-bench
```

Run the included offline benchmark demo without any API keys or running Ollama server:

```bash
npx llm-router-bench run --config fixtures/offline-bench.json --format markdown
```

Or emit machine-readable JSON for CI dashboards:

```bash
npx llm-router-bench run --config fixtures/offline-bench.json --format json
```

## CLI Usage

```text
llm-router-bench run --config <bench.json> [--format markdown|json]
```

Supported provider `kind` values in `bench.json`:

- `"mock"` — deterministic offline simulator (`latenciesMs`, `tokensPerSec`, `jsonValidityRate`, `errorRate`, `pricing`)
- `"ollama"` — local or remote Ollama `/api/generate` endpoint (`baseUrl`, `model`, `pricing.hourlyHardwareCostUsd`)
- `"openai-compatible"` — OpenAI, OpenRouter, vLLM, LM Studio, or llama.cpp `/v1/chat/completions` (`baseUrl`, `apiKey` or `apiKeyEnv`, `model`, `pricing`)

## Programmatic Benchmark Example

```ts
import {
  OllamaProvider,
  OpenAiCompatibleProvider,
  formatBenchmarkMarkdown,
  runBenchmark,
} from '@adamblansett/local-llm-router-bench';

const local = new OllamaProvider({
  id: 'local-qwen-7b',
  model: 'qwen2.5:7b-instruct',
  baseUrl: 'http://127.0.0.1:11434',
  pricing: { hourlyHardwareCostUsd: 0.45 },
});

const hosted = new OpenAiCompatibleProvider({
  id: 'hosted-gpt-4o-mini',
  model: 'gpt-4o-mini',
  apiKey: process.env.OPENAI_API_KEY,
  pricing: {
    inputCostPer1MTokensUsd: 0.15,
    outputCostPer1MTokensUsd: 0.6,
  },
});

const report = await runBenchmark(
  [local, hosted],
  [
    'Classify support ticket: API returns 503 after deploy.',
    'Classify support ticket: Invoice CSV export fails on large orgs.',
  ],
  { requiredKeys: ['summary', 'confidence', 'tags'] },
);

console.log(formatBenchmarkMarkdown(report));
```

## Policy-Driven Router Example

```ts
import {
  OllamaProvider,
  OpenAiCompatibleProvider,
  createLlmRouter,
} from '@adamblansett/local-llm-router-bench';

const router = createLlmRouter({
  providers: [
    new OllamaProvider({
      id: 'local-qwen-7b',
      model: 'qwen2.5:7b-instruct',
      pricing: { hourlyHardwareCostUsd: 0.45 },
    }),
    new OpenAiCompatibleProvider({
      id: 'hosted-gpt-4o-mini',
      model: 'gpt-4o-mini',
      apiKey: process.env.OPENAI_API_KEY,
      pricing: { inputCostPer1MTokensUsd: 0.15, outputCostPer1MTokensUsd: 0.6 },
    }),
  ],
  policy: 'local-with-hosted-fallback',
  fallback: {
    maxLatencyMs: 800,
    requireValidJson: true,
    requiredKeys: ['summary', 'confidence'],
  },
});

const response = await router.generate('Extract summary and confidence JSON.');
console.log({
  provider: response.selectedProviderId,
  fallbackUsed: response.fallbackUsed,
  text: response.result.text,
});
```

Available routing policies:

- `'cost-first'` — ranks providers by lowest estimated per-request cost.
- `'latency-first'` — ranks providers by latency hints and live EWMA observed latency.
- `'local-with-hosted-fallback'` — prefers `local` providers first and transparently falls back to `hosted` on error, `maxLatencyMs` breach, or invalid structured JSON.

## Related Tooling

- [llm-infra-calc](https://github.com/adamblansett/llm-infra-calc) — VRAM, quantization, KV-cache, and hardware cost estimation for self-hosted LLM deployments.
- [llm-eval-toolkit](https://github.com/adamblansett/llm-eval-toolkit) — deterministic prompt evaluation, regression assertions, and structured output grading.

## License

MIT © 2026 [Adam Blansett](https://github.com/adamblansett/local-llm-router-bench)

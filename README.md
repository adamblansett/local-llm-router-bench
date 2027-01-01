# @adamblansett/local-llm-router-bench

Zero-dependency TypeScript library and CLI (`llm-router-bench`) for benchmarking local vs. hosted LLMs, modeling GPU break-even volume, and routing requests with automatic quality, latency, and error fallbacks.

- **Zero runtime dependencies** — uses native `fetch` and standard Node 20+ APIs.
- **Benchmarking & CSV/JSON/Markdown Export** — measures `p50` / `p95` / `p99` latency, throughput (`tokensPerSec`), structured-JSON schema adherence (`requiredKeys` + `JSON.parse`), and cost per 1,000 requests (amortized local GPU hourly cost vs. hosted per-1M-token pricing).
- **GPU Break-Even Calculator** — `calculateBreakEvenVolume` and `llm-router-bench breakeven` quantify monthly capacity, effective cost per 1k requests at utilization, break-even monthly volume, and projected monthly savings.
- **Policy-driven Router** — `cost-first`, `latency-first`, and `local-with-hosted-fallback` (tries local first and transparently falls back to hosted if local fails, exceeds `maxLatencyMs`, or emits invalid structured JSON).
- **Offline-ready** — ships with `MockBenchmarkProvider` and `fixtures/offline-bench.json` for deterministic CI and local dry runs.

> **Important Benchmark Disclaimer (Validate Routing Policies in Staging):**
> `local-llm-router-bench` is a benchmarking and routing-policy library provided **"as is"**, without warranty of any kind, under the MIT License. Latency, throughput, cost, and JSON-adherence figures are engineering estimates; validate routing and fallback policies on your own workloads in staging before production deployment.
> **AI & Automated Output Notice:** AI models and automated tools can make mistakes—outputs may be inaccurate, incomplete, outdated, or hallucinated and do not constitute financial, investment, accounting, tax, legal, or other professional advice. Always verify results independently with a qualified professional before acting or relying on them.
> **No Liability (Use at Your Own Risk):** Neither the author nor any contributors shall be held liable for any direct, indirect, incidental, consequential, financial, or other damages, losses, penalties, or decisions arising from the use of or reliance on this software or its outputs.

## 60-Second Quickstart

```bash
npm install @adamblansett/local-llm-router-bench
```

Run the included offline benchmark demo without any API keys or running Ollama server:

```bash
npx llm-router-bench run --config fixtures/offline-bench.json --format markdown
```

Emit RFC 4180 CSV for spreadsheets or BI pipelines:

```bash
npx llm-router-bench run --config fixtures/offline-bench.json --format csv
```

Or emit machine-readable JSON for CI dashboards:

```bash
npx llm-router-bench run --config fixtures/offline-bench.json --format json
```

Run the GPU break-even calculator from the CLI:

```bash
npx llm-router-bench breakeven --gpu-hourly 0.45 --rps 5 --hosted-per-1k 0.50 --utilization 0.5 --format json
```

## CLI Usage

```text
llm-router-bench run --config <bench.json> [--format markdown|json|csv]
llm-router-bench breakeven --gpu-hourly <num> --rps <num> --hosted-per-1k <num> [--utilization 0.5] [--format json|markdown]
```

Supported provider `kind` values in `bench.json`:

- `"mock"` — deterministic offline simulator (`latenciesMs`, `tokensPerSec`, `jsonValidityRate`, `errorRate`, `pricing`)
- `"ollama"` — local or remote Ollama `/api/generate` endpoint (`baseUrl`, `model`, `pricing.hourlyHardwareCostUsd`)
- `"openai-compatible"` — OpenAI, OpenRouter, vLLM, LM Studio, or llama.cpp `/v1/chat/completions` (`baseUrl`, `apiKey` or `apiKeyEnv`, `model`, `pricing`)

## CSV Export Example

`formatBenchmarkCsv(report)` (and `--format csv`) emits an RFC 4180 CSV table with one row per provider:

```ts
import {
  MockBenchmarkProvider,
  formatBenchmarkCsv,
  runBenchmark,
} from '@adamblansett/local-llm-router-bench';

const report = await runBenchmark(
  [
    new MockBenchmarkProvider({
      id: 'local-qwen-7b',
      kind: 'local',
      model: 'qwen2.5:7b-instruct',
      latenciesMs: [145, 160, 152],
      tokensPerSec: 62,
      pricing: { hourlyHardwareCostUsd: 0.45 },
    }),
  ],
  ['Classify ticket: 503 after deploy'],
);

console.log(formatBenchmarkCsv(report));
```

## Break-Even Math (`calculateBreakEvenVolume`)

Dedicated or reserved local GPUs carry a fixed monthly cost, while hosted APIs scale linearly per request. Given:

- `gpuHourlyCostUsd` ($C_{\text{hr}}$)
- `localThroughputRps` ($R_{\text{rps}}$)
- `hostedCostPer1kUsd` ($C_{\text{1k,hosted}}$)
- `utilizationFactor` ($u \in (0, 1]$, default `1`)
- `hoursPerMonth` ($H$, default `730`)

The calculator computes:

1. `monthlyFixedCostUsd` $= C_{\text{hr}} \times H$
2. `localCapacityRequestsPerMonth` $= \lfloor R_{\text{rps}} \times 3600 \times H \times u \rfloor$
3. `localEffectiveCostPer1kAtCapacityUsd` $= \frac{\text{monthlyFixedCostUsd}}{\text{localCapacityRequestsPerMonth}} \times 1000$
4. `breakEvenRequestsPerMonth` $= \left\lceil \frac{\text{monthlyFixedCostUsd}}{C_{\text{1k,hosted}}} \times 1000 \right\rceil$ (or `null` when `localEffectiveCostPer1kAtCapacityUsd >= hostedCostPer1kUsd`)
5. `projectedMonthlySavingsAtCapacityUsd` $= \left(\frac{\text{localCapacityRequestsPerMonth}}{1000} \times C_{\text{1k,hosted}}\right) - \text{monthlyFixedCostUsd}$
6. `verdict`: `'local-cheaper-above-breakeven'` or `'hosted-always-cheaper'`

```ts
import { calculateBreakEvenVolume } from '@adamblansett/local-llm-router-bench';

const analysis = calculateBreakEvenVolume({
  gpuHourlyCostUsd: 0.45,
  localThroughputRps: 5,
  hostedCostPer1kUsd: 0.5,
  utilizationFactor: 0.5,
  hoursPerMonth: 730,
});

console.log(analysis);
// {
//   monthlyFixedCostUsd: 328.5,
//   localCapacityRequestsPerMonth: 6570000,
//   localEffectiveCostPer1kAtCapacityUsd: 0.05,
//   breakEvenRequestsPerMonth: 657000,
//   projectedMonthlySavingsAtCapacityUsd: 2956.5,
//   verdict: 'local-cheaper-above-breakeven'
// }
```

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

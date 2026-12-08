import type {
  LlmProviderAdapter,
  LlmProviderPricing,
  ProviderKind,
} from '../providers/types.js';
import { computeTokensPerSec } from '../providers/utils.js';
import {
  estimateRequestCostUsd,
  percentile,
  roundTo,
  validateStructuredJson,
} from './metrics.js';

/**
 * Prompt specification accepted by {@link runBenchmark}.
 */
export type BenchmarkPromptInput =
  | string
  | {
      readonly id?: string;
      readonly prompt: string;
      readonly requiredKeys?: readonly string[];
      readonly systemPrompt?: string;
    };

/**
 * Options controlling {@link runBenchmark}.
 */
export interface BenchmarkOptions {
  readonly requiredKeys?: readonly string[];
  readonly jsonMode?: boolean;
  readonly systemPrompt?: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly pricingByProviderId?: Readonly<Record<string, LlmProviderPricing>>;
  readonly concurrency?: number;
  readonly now?: () => Date;
}

/**
 * Per-prompt execution record inside a provider benchmark summary.
 */
export interface BenchmarkSampleResult {
  readonly promptId: string;
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly tokensPerSec: number;
  readonly jsonValid: boolean;
  readonly missingKeys: readonly string[];
  readonly costUsd: number;
  readonly error?: string;
}

/**
 * Latency distribution summary in milliseconds.
 */
export interface LatencySummary {
  readonly min: number;
  readonly mean: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
}

/**
 * Throughput distribution summary in tokens per second.
 */
export interface ThroughputSummary {
  readonly mean: number;
  readonly min: number;
  readonly max: number;
}

/**
 * Aggregated benchmark statistics for a single provider.
 */
export interface ProviderBenchmarkSummary {
  readonly providerId: string;
  readonly kind: ProviderKind;
  readonly model: string;
  readonly totalRequests: number;
  readonly successfulRequests: number;
  readonly failedRequests: number;
  readonly errorRatePct: number;
  readonly latencyMs: LatencySummary;
  readonly tokensPerSec: ThroughputSummary;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly jsonAdherencePct: number;
  readonly validJsonCount: number;
  readonly estimatedCostPer1kRequestsUsd: number;
  readonly totalCostUsd: number;
  readonly samples: readonly BenchmarkSampleResult[];
}

/**
 * Complete benchmark report across all tested providers.
 */
export interface BenchmarkReport {
  readonly timestamp: string;
  readonly promptCount: number;
  readonly requiredKeys: readonly string[];
  readonly providers: readonly ProviderBenchmarkSummary[];
  readonly fastestP95ProviderId: string | null;
  readonly cheapestProviderId: string | null;
  readonly highestJsonAdherenceProviderId: string | null;
}

interface NormalizedPrompt {
  readonly id: string;
  readonly prompt: string;
  readonly requiredKeys: readonly string[];
  readonly systemPrompt?: string;
}

function normalizePrompts(
  prompts: readonly BenchmarkPromptInput[],
  defaultRequiredKeys: readonly string[],
): NormalizedPrompt[] {
  return prompts.map((entry, index) => {
    if (typeof entry === 'string') {
      return {
        id: `prompt-${index + 1}`,
        prompt: entry,
        requiredKeys: defaultRequiredKeys,
      };
    }
    return {
      id: entry.id ?? `prompt-${index + 1}`,
      prompt: entry.prompt,
      requiredKeys: entry.requiredKeys ?? defaultRequiredKeys,
      systemPrompt: entry.systemPrompt,
    };
  });
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      const item = items[current];
      if (item !== undefined) {
        results[current] = await worker(item, current);
      }
    }
  }

  const workerCount = Math.min(Math.max(1, Math.floor(concurrency)), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

function summarizeProvider(
  provider: LlmProviderAdapter,
  samples: readonly BenchmarkSampleResult[],
): ProviderBenchmarkSummary {
  const successful = samples.filter((s) => s.ok);
  const latencies = successful.map((s) => s.latencyMs);
  const throughputs = successful.map((s) => s.tokensPerSec);

  const latencyMean =
    latencies.length > 0
      ? latencies.reduce((sum, v) => sum + v, 0) / latencies.length
      : 0;
  const tpsMean =
    throughputs.length > 0
      ? throughputs.reduce((sum, v) => sum + v, 0) / throughputs.length
      : 0;

  const validJsonCount = samples.filter((s) => s.ok && s.jsonValid).length;
  const totalRequests = samples.length;
  const successfulRequests = successful.length;
  const failedRequests = totalRequests - successfulRequests;
  const totalCostUsd = samples.reduce((sum, s) => sum + s.costUsd, 0);
  const meanCostPerRequest =
    successfulRequests > 0 ? totalCostUsd / successfulRequests : 0;

  return {
    providerId: provider.id,
    kind: provider.kind,
    model: provider.model,
    totalRequests,
    successfulRequests,
    failedRequests,
    errorRatePct: roundTo(
      totalRequests > 0 ? (failedRequests / totalRequests) * 100 : 0,
      2,
    ),
    latencyMs: {
      min: latencies.length > 0 ? roundTo(Math.min(...latencies), 2) : 0,
      mean: roundTo(latencyMean, 2),
      p50: roundTo(percentile(latencies, 50), 2),
      p95: roundTo(percentile(latencies, 95), 2),
      p99: roundTo(percentile(latencies, 99), 2),
      max: latencies.length > 0 ? roundTo(Math.max(...latencies), 2) : 0,
    },
    tokensPerSec: {
      mean: roundTo(tpsMean, 2),
      min: throughputs.length > 0 ? roundTo(Math.min(...throughputs), 2) : 0,
      max: throughputs.length > 0 ? roundTo(Math.max(...throughputs), 2) : 0,
    },
    totalInputTokens: samples.reduce((sum, s) => sum + s.inputTokens, 0),
    totalOutputTokens: samples.reduce((sum, s) => sum + s.outputTokens, 0),
    jsonAdherencePct: roundTo(
      totalRequests > 0 ? (validJsonCount / totalRequests) * 100 : 0,
      2,
    ),
    validJsonCount,
    estimatedCostPer1kRequestsUsd: roundTo(meanCostPerRequest * 1000, 4),
    totalCostUsd: roundTo(totalCostUsd, 6),
    samples,
  };
}

function selectWinners(summaries: readonly ProviderBenchmarkSummary[]): {
  fastestP95ProviderId: string | null;
  cheapestProviderId: string | null;
  highestJsonAdherenceProviderId: string | null;
} {
  const viable = summaries.filter((s) => s.successfulRequests > 0);
  if (viable.length === 0) {
    return {
      fastestP95ProviderId: null,
      cheapestProviderId: null,
      highestJsonAdherenceProviderId: null,
    };
  }

  const fastest = [...viable].sort((a, b) => a.latencyMs.p95 - b.latencyMs.p95)[0];
  const cheapest = [...viable].sort(
    (a, b) => a.estimatedCostPer1kRequestsUsd - b.estimatedCostPer1kRequestsUsd,
  )[0];
  const bestJson = [...viable].sort((a, b) => {
    if (b.jsonAdherencePct !== a.jsonAdherencePct) {
      return b.jsonAdherencePct - a.jsonAdherencePct;
    }
    return a.latencyMs.p95 - b.latencyMs.p95;
  })[0];

  return {
    fastestP95ProviderId: fastest?.providerId ?? null,
    cheapestProviderId: cheapest?.providerId ?? null,
    highestJsonAdherenceProviderId: bestJson?.providerId ?? null,
  };
}

/**
 * Execute a prompt suite across one or more LLM providers and compute
 * latency percentiles, throughput, structured-JSON adherence, and cost per 1k requests.
 */
export async function runBenchmark(
  providers: readonly LlmProviderAdapter[],
  prompts: readonly BenchmarkPromptInput[],
  options: BenchmarkOptions = {},
): Promise<BenchmarkReport> {
  if (providers.length === 0) {
    throw new Error('runBenchmark requires at least one provider.');
  }
  if (prompts.length === 0) {
    throw new Error('runBenchmark requires at least one prompt.');
  }

  const defaultRequiredKeys = options.requiredKeys ?? [];
  const normalizedPrompts = normalizePrompts(prompts, defaultRequiredKeys);
  const concurrency = options.concurrency ?? 1;
  const jsonMode = options.jsonMode ?? defaultRequiredKeys.length > 0;

  const summaries: ProviderBenchmarkSummary[] = [];

  for (const provider of providers) {
    const pricing = options.pricingByProviderId?.[provider.id] ?? provider.pricing;

    const samples = await mapWithConcurrency(
      normalizedPrompts,
      concurrency,
      async (item): Promise<BenchmarkSampleResult> => {
        try {
          const result = await provider.generate(item.prompt, {
            systemPrompt: item.systemPrompt ?? options.systemPrompt,
            temperature: options.temperature,
            maxTokens: options.maxTokens,
            jsonMode,
          });

          const tps =
            result.tokensPerSec ??
            computeTokensPerSec(result.outputTokens, result.latencyMs);
          const jsonCheck = validateStructuredJson(result.text, item.requiredKeys);
          const costUsd = estimateRequestCostUsd({
            kind: provider.kind,
            latencyMs: result.latencyMs,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            pricing,
          });

          return {
            promptId: item.id,
            ok: true,
            latencyMs: result.latencyMs,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            tokensPerSec: tps,
            jsonValid: jsonCheck.valid,
            missingKeys: jsonCheck.missingKeys,
            costUsd,
          };
        } catch (err) {
          return {
            promptId: item.id,
            ok: false,
            latencyMs: 0,
            inputTokens: 0,
            outputTokens: 0,
            tokensPerSec: 0,
            jsonValid: false,
            missingKeys: [...item.requiredKeys],
            costUsd: 0,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      },
    );

    summaries.push(summarizeProvider(provider, samples));
  }

  const winners = selectWinners(summaries);
  const timestamp = (options.now ? options.now() : new Date()).toISOString();

  return {
    timestamp,
    promptCount: normalizedPrompts.length,
    requiredKeys: [...defaultRequiredKeys],
    providers: summaries,
    ...winners,
  };
}

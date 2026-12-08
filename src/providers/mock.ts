import type {
  LlmGenerateOptions,
  LlmGenerateResult,
  LlmProviderAdapter,
  LlmProviderPricing,
  ProviderKind,
} from './types.js';
import { computeTokensPerSec, estimateTokenCount } from './utils.js';

/**
 * Configuration for {@link MockBenchmarkProvider}.
 */
export interface MockBenchmarkProviderConfig {
  readonly id: string;
  readonly kind?: ProviderKind;
  readonly model: string;
  readonly pricing?: LlmProviderPricing;
  /** Default simulated latency in milliseconds when `latenciesMs` is not provided. */
  readonly latencyMs?: number;
  /** Optional deterministic per-call latency schedule (cycled across calls). */
  readonly latenciesMs?: readonly number[];
  /** Simulated generation throughput in tokens/sec. */
  readonly tokensPerSec?: number;
  /** Optional fixed output token count per call. */
  readonly outputTokens?: number;
  /**
   * Fraction of calls in `[0, 1]` that produce valid JSON (default `1`).
   * Applied deterministically across sequential calls without randomness.
   */
  readonly jsonValidityRate?: number;
  /**
   * Fraction of calls in `[0, 1]` that throw an error (default `0`).
   * Applied deterministically across sequential calls without randomness.
   */
  readonly errorRate?: number;
  /** Explicit 0-based call indices that should throw an error. */
  readonly failOnCallIndices?: readonly number[];
  /** Error message thrown on simulated failures. */
  readonly errorMessage?: string;
  /** Keys included in auto-generated JSON responses. */
  readonly responseKeys?: readonly string[];
  /** Optional explicit sequence of responses or Errors (cycled across calls). */
  readonly responses?: readonly (string | Error)[];
  /** Optional custom deterministic response builder. */
  readonly responseBuilder?: (
    prompt: string,
    callIndex: number,
    options?: LlmGenerateOptions,
  ) => string;
  /** When true, awaits the simulated latency via `setTimeout` (default `false`). */
  readonly simulateDelay?: boolean;
}

function shouldTriggerRate(rate: number, callIndex: number): boolean {
  if (rate <= 0) {
    return false;
  }
  if (rate >= 1) {
    return true;
  }
  return Math.floor((callIndex + 1) * rate) > Math.floor(callIndex * rate);
}

function clampRate(value: number | undefined, fallback: number, name: string): number {
  const rate = value ?? fallback;
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new RangeError(`${name} must be between 0 and 1 (received ${String(value)})`);
  }
  return rate;
}

/**
 * Deterministic offline LLM provider for unit tests, routing simulations,
 * and offline CLI benchmarks.
 */
export class MockBenchmarkProvider implements LlmProviderAdapter {
  public readonly id: string;
  public readonly kind: ProviderKind;
  public readonly model: string;
  public readonly pricing?: LlmProviderPricing;

  private readonly config: MockBenchmarkProviderConfig;
  private readonly jsonValidityRate: number;
  private readonly errorRate: number;
  private readonly failIndices: ReadonlySet<number>;
  private callCount = 0;

  public constructor(config: MockBenchmarkProviderConfig) {
    if (!config.id.trim()) {
      throw new Error('MockBenchmarkProvider requires a non-empty id.');
    }
    if (!config.model.trim()) {
      throw new Error('MockBenchmarkProvider requires a non-empty model.');
    }

    this.id = config.id;
    this.kind = config.kind ?? 'local';
    this.model = config.model;
    this.pricing = config.pricing;
    this.config = config;
    this.jsonValidityRate = clampRate(config.jsonValidityRate, 1, 'jsonValidityRate');
    this.errorRate = clampRate(config.errorRate, 0, 'errorRate');
    this.failIndices = new Set(config.failOnCallIndices ?? []);
  }

  /**
   * Reset the internal call counter for repeatable test scenarios.
   */
  public reset(): void {
    this.callCount = 0;
  }

  public async generate(
    prompt: string,
    options?: LlmGenerateOptions,
  ): Promise<LlmGenerateResult> {
    const callIndex = this.callCount++;

    if (options?.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error('Aborted');
    }

    const latencyMs = this.resolveLatencyMs(callIndex);

    if (this.config.simulateDelay && latencyMs > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, latencyMs);
      });
    }

    if (this.failIndices.has(callIndex) || shouldTriggerRate(this.errorRate, callIndex)) {
      throw new Error(
        this.config.errorMessage ??
          `[${this.id}] Simulated provider failure on call #${callIndex}`,
      );
    }

    const explicitResponses = this.config.responses;
    if (explicitResponses && explicitResponses.length > 0) {
      const entry = explicitResponses[callIndex % explicitResponses.length];
      if (entry instanceof Error) {
        throw entry;
      }
      if (typeof entry === 'string') {
        return this.buildResult(prompt, entry, latencyMs);
      }
    }

    if (this.config.responseBuilder) {
      const text = this.config.responseBuilder(prompt, callIndex, options);
      return this.buildResult(prompt, text, latencyMs);
    }

    const validJson = shouldTriggerRate(this.jsonValidityRate, callIndex);
    const text = validJson
      ? this.buildValidJsonPayload(prompt, callIndex)
      : `{"partial": "truncated output from ${this.model} on call ${callIndex}"`;

    return this.buildResult(prompt, text, latencyMs);
  }

  private resolveLatencyMs(callIndex: number): number {
    const schedule = this.config.latenciesMs;
    if (schedule && schedule.length > 0) {
      const value = schedule[callIndex % schedule.length];
      if (value !== undefined) {
        return value;
      }
    }
    return this.config.latencyMs ?? 120;
  }

  private buildValidJsonPayload(prompt: string, callIndex: number): string {
    const keys = this.config.responseKeys ?? ['answer', 'confidence', 'reasoning'];
    const payload: Record<string, unknown> = {};
    for (const key of keys) {
      if (key === 'confidence' || key === 'score') {
        payload[key] = 0.92;
      } else if (key === 'tags' || key === 'items') {
        payload[key] = ['local-llm', 'benchmark'];
      } else {
        payload[key] = `${this.model} response #${callIndex} for: ${prompt.slice(0, 48)}`;
      }
    }
    return JSON.stringify(payload);
  }

  private buildResult(prompt: string, text: string, latencyMs: number): LlmGenerateResult {
    const inputTokens = estimateTokenCount(prompt);
    const tokensPerSec = this.config.tokensPerSec ?? 45;
    const outputTokens =
      this.config.outputTokens ??
      Math.max(estimateTokenCount(text), Math.round((tokensPerSec * latencyMs) / 1000));

    return {
      text,
      latencyMs,
      inputTokens,
      outputTokens,
      tokensPerSec:
        this.config.tokensPerSec ?? computeTokensPerSec(outputTokens, latencyMs),
      model: this.model,
      providerId: this.id,
    };
  }
}

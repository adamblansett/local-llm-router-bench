/**
 * Deployment kind for an LLM provider adapter.
 */
export type ProviderKind = 'local' | 'hosted';

/**
 * Pricing parameters used to estimate cost per request and cost per 1k requests.
 *
 * - For `local` providers, `hourlyHardwareCostUsd` amortizes local GPU/server hourly
 *   cost across the request's execution duration (`latencyMs / 3_600_000`).
 * - For `hosted` providers, `inputCostPer1MTokensUsd` and `outputCostPer1MTokensUsd`
 *   compute token-level API spend.
 */
export interface LlmProviderPricing {
  readonly hourlyHardwareCostUsd?: number;
  readonly inputCostPer1MTokensUsd?: number;
  readonly outputCostPer1MTokensUsd?: number;
}

/**
 * Per-request generation options passed to an {@link LlmProviderAdapter}.
 */
export interface LlmGenerateOptions {
  readonly systemPrompt?: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly jsonMode?: boolean;
  readonly signal?: AbortSignal;
}

/**
 * Normalized output returned by an {@link LlmProviderAdapter}.
 */
export interface LlmGenerateResult {
  readonly text: string;
  readonly latencyMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly tokensPerSec?: number;
  readonly model: string;
  readonly providerId: string;
}

/**
 * Uniform adapter interface implemented by local and hosted LLM providers.
 */
export interface LlmProviderAdapter {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly model: string;
  readonly pricing?: LlmProviderPricing;
  generate(prompt: string, options?: LlmGenerateOptions): Promise<LlmGenerateResult>;
}

/**
 * Standard Fetch API signature for dependency injection in offline tests.
 */
export type FetchLike = typeof globalThis.fetch;

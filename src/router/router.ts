import { estimateRequestCostUsd, validateStructuredJson } from '../benchmark/metrics.js';
import type {
  LlmGenerateOptions,
  LlmGenerateResult,
  LlmProviderAdapter,
  ProviderKind,
} from '../providers/types.js';

/**
 * Supported routing policies for {@link createLlmRouter}.
 */
export type RoutingPolicy =
  | 'cost-first'
  | 'latency-first'
  | 'local-with-hosted-fallback';

/**
 * Guardrails that trigger transparent fallback when violated by a candidate provider.
 */
export interface RouterFallbackConfig {
  /** Maximum acceptable latency in ms before falling back to the next provider. */
  readonly maxLatencyMs?: number;
  /** When true, rejects responses that are not valid JSON (`JSON.parse`). */
  readonly requireValidJson?: boolean;
  /** Required top-level JSON keys; implies JSON validation when non-empty. */
  readonly requiredKeys?: readonly string[];
}

/**
 * Configuration for {@link createLlmRouter}.
 */
export interface CreateLlmRouterOptions {
  readonly providers: readonly LlmProviderAdapter[];
  readonly policy: RoutingPolicy;
  readonly fallback?: RouterFallbackConfig;
  /** Optional initial latency hints (ms) keyed by `provider.id` for `latency-first`. */
  readonly latencyHintsMs?: Readonly<Record<string, number>>;
}

/**
 * Per-request options accepted by {@link LlmRouter.generate}.
 */
export interface RoutedGenerateOptions extends LlmGenerateOptions {
  /** Override required JSON keys for this request. */
  readonly requiredKeys?: readonly string[];
  /** Override JSON requirement for this request. */
  readonly requireValidJson?: boolean;
  /** Override max latency threshold (ms) for this request. */
  readonly maxLatencyMs?: number;
}

/**
 * Outcome of a single candidate provider attempt during routing.
 */
export interface RoutingAttempt {
  readonly providerId: string;
  readonly kind: ProviderKind;
  readonly model: string;
  readonly status: 'success' | 'error' | 'rejected_latency' | 'rejected_json';
  readonly latencyMs?: number;
  readonly reason?: string;
}

/**
 * Result returned by {@link LlmRouter.generate}.
 */
export interface RoutedGenerateResult {
  readonly result: LlmGenerateResult;
  readonly selectedProviderId: string;
  readonly policy: RoutingPolicy;
  readonly fallbackUsed: boolean;
  readonly attempts: readonly RoutingAttempt[];
}

/**
 * Cumulative telemetry snapshot for an {@link LlmRouter} instance.
 */
export interface RouterStats {
  readonly policy: RoutingPolicy;
  readonly totalRequests: number;
  readonly fallbackCount: number;
  readonly providerSuccesses: Readonly<Record<string, number>>;
  readonly providerFailures: Readonly<Record<string, number>>;
  readonly observedLatencyMs: Readonly<Record<string, number>>;
}

/**
 * Error thrown when every candidate provider fails or violates routing guardrails.
 */
export class LlmRouterError extends Error {
  public readonly attempts: readonly RoutingAttempt[];

  public constructor(message: string, attempts: readonly RoutingAttempt[]) {
    super(message);
    this.name = 'LlmRouterError';
    this.attempts = attempts;
  }
}

/**
 * Policy-driven LLM router returned by {@link createLlmRouter}.
 */
export interface LlmRouter {
  readonly policy: RoutingPolicy;
  generate(prompt: string, options?: RoutedGenerateOptions): Promise<RoutedGenerateResult>;
  getStats(): RouterStats;
}

const BASELINE_INPUT_TOKENS = 500;
const BASELINE_OUTPUT_TOKENS = 200;
const EWMA_ALPHA = 0.5;

function estimateReferenceCost(
  provider: LlmProviderAdapter,
  latencyHintMs: number,
): number {
  return estimateRequestCostUsd({
    kind: provider.kind,
    latencyMs: latencyHintMs,
    inputTokens: BASELINE_INPUT_TOKENS,
    outputTokens: BASELINE_OUTPUT_TOKENS,
    pricing: provider.pricing,
  });
}

/**
 * Create a policy-driven router across local and hosted {@link LlmProviderAdapter} instances.
 */
export function createLlmRouter(config: CreateLlmRouterOptions): LlmRouter {
  if (config.providers.length === 0) {
    throw new Error('createLlmRouter requires at least one provider.');
  }

  const providers = [...config.providers];
  const policy = config.policy;
  const fallbackConfig = config.fallback ?? {};
  const latencyHints = config.latencyHintsMs ?? {};

  let totalRequests = 0;
  let fallbackCount = 0;
  const providerSuccesses: Record<string, number> = {};
  const providerFailures: Record<string, number> = {};
  const observedLatencyMs: Record<string, number> = {};

  for (const p of providers) {
    providerSuccesses[p.id] = 0;
    providerFailures[p.id] = 0;
  }

  function recordLatency(providerId: string, latencyMs: number): void {
    const previous = observedLatencyMs[providerId];
    observedLatencyMs[providerId] =
      previous === undefined
        ? latencyMs
        : previous * (1 - EWMA_ALPHA) + latencyMs * EWMA_ALPHA;
  }

  function rankCandidates(): LlmProviderAdapter[] {
    const indexed = providers.map((provider, index) => ({ provider, index }));

    if (policy === 'local-with-hosted-fallback') {
      return indexed
        .sort((a, b) => {
          const aRank = a.provider.kind === 'local' ? 0 : 1;
          const bRank = b.provider.kind === 'local' ? 0 : 1;
          if (aRank !== bRank) {
            return aRank - bRank;
          }
          return a.index - b.index;
        })
        .map((entry) => entry.provider);
    }

    if (policy === 'cost-first') {
      return indexed
        .sort((a, b) => {
          const aCost = estimateReferenceCost(
            a.provider,
            observedLatencyMs[a.provider.id] ?? latencyHints[a.provider.id] ?? 100,
          );
          const bCost = estimateReferenceCost(
            b.provider,
            observedLatencyMs[b.provider.id] ?? latencyHints[b.provider.id] ?? 100,
          );
          if (aCost !== bCost) {
            return aCost - bCost;
          }
          const aKindRank = a.provider.kind === 'local' ? 0 : 1;
          const bKindRank = b.provider.kind === 'local' ? 0 : 1;
          if (aKindRank !== bKindRank) {
            return aKindRank - bKindRank;
          }
          return a.index - b.index;
        })
        .map((entry) => entry.provider);
    }

    // latency-first: untried providers without hints default to 0 so they can be probed,
    // while hinted or observed providers sort strictly by ascending latency.
    return indexed
      .sort((a, b) => {
        const aLatency =
          observedLatencyMs[a.provider.id] ?? latencyHints[a.provider.id] ?? 0;
        const bLatency =
          observedLatencyMs[b.provider.id] ?? latencyHints[b.provider.id] ?? 0;
        if (aLatency !== bLatency) {
          return aLatency - bLatency;
        }
        return a.index - b.index;
      })
      .map((entry) => entry.provider);
  }

  return {
    policy,

    async generate(
      prompt: string,
      options?: RoutedGenerateOptions,
    ): Promise<RoutedGenerateResult> {
      totalRequests++;
      const candidates = rankCandidates();
      const attempts: RoutingAttempt[] = [];

      const maxLatencyMs = options?.maxLatencyMs ?? fallbackConfig.maxLatencyMs;
      const requiredKeys = options?.requiredKeys ?? fallbackConfig.requiredKeys ?? [];
      const requireValidJson =
        options?.requireValidJson ??
        fallbackConfig.requireValidJson ??
        requiredKeys.length > 0;

      const generateOptions: LlmGenerateOptions = {
        systemPrompt: options?.systemPrompt,
        temperature: options?.temperature,
        maxTokens: options?.maxTokens,
        jsonMode: options?.jsonMode ?? requireValidJson,
        signal: options?.signal,
      };

      for (let i = 0; i < candidates.length; i++) {
        const provider = candidates[i];
        if (!provider) {
          continue;
        }
        const hasRemainingFallback = i < candidates.length - 1;
        const enforceGuardrails =
          policy === 'local-with-hosted-fallback'
            ? provider.kind === 'local'
            : hasRemainingFallback;

        try {
          const result = await provider.generate(prompt, generateOptions);
          recordLatency(provider.id, result.latencyMs);

          if (
            enforceGuardrails &&
            maxLatencyMs !== undefined &&
            result.latencyMs > maxLatencyMs
          ) {
            providerFailures[provider.id] = (providerFailures[provider.id] ?? 0) + 1;
            attempts.push({
              providerId: provider.id,
              kind: provider.kind,
              model: provider.model,
              status: 'rejected_latency',
              latencyMs: result.latencyMs,
              reason: `Latency ${result.latencyMs}ms exceeded maxLatencyMs ${maxLatencyMs}ms`,
            });
            continue;
          }

          if (enforceGuardrails && (requireValidJson || requiredKeys.length > 0)) {
            const jsonCheck = validateStructuredJson(result.text, requiredKeys);
            if (!jsonCheck.valid) {
              providerFailures[provider.id] = (providerFailures[provider.id] ?? 0) + 1;
              attempts.push({
                providerId: provider.id,
                kind: provider.kind,
                model: provider.model,
                status: 'rejected_json',
                latencyMs: result.latencyMs,
                reason: jsonCheck.error ?? 'Invalid structured JSON response',
              });
              continue;
            }
          }

          providerSuccesses[provider.id] = (providerSuccesses[provider.id] ?? 0) + 1;
          attempts.push({
            providerId: provider.id,
            kind: provider.kind,
            model: provider.model,
            status: 'success',
            latencyMs: result.latencyMs,
          });

          const fallbackUsed = attempts.length > 1;
          if (fallbackUsed) {
            fallbackCount++;
          }

          return {
            result,
            selectedProviderId: provider.id,
            policy,
            fallbackUsed,
            attempts,
          };
        } catch (err) {
          providerFailures[provider.id] = (providerFailures[provider.id] ?? 0) + 1;
          attempts.push({
            providerId: provider.id,
            kind: provider.kind,
            model: provider.model,
            status: 'error',
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }

      const summary = attempts
        .map((a) => `${a.providerId} (${a.status}: ${a.reason ?? 'unknown'})`)
        .join('; ');

      throw new LlmRouterError(
        `All ${candidates.length} provider(s) failed under policy "${policy}": ${summary}`,
        attempts,
      );
    },

    getStats(): RouterStats {
      return {
        policy,
        totalRequests,
        fallbackCount,
        providerSuccesses: { ...providerSuccesses },
        providerFailures: { ...providerFailures },
        observedLatencyMs: { ...observedLatencyMs },
      };
    },
  };
}

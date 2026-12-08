import type { LlmProviderPricing, ProviderKind } from '../providers/types.js';

/**
 * Round a floating-point number to a fixed number of decimal places.
 */
export function roundTo(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Compute percentile `p` (`0..100`) using linear interpolation between
 * adjacent sorted ranks: `rank = (p / 100) * (n - 1)`.
 */
export function percentile(values: readonly number[], p: number): number {
  if (p < 0 || p > 100 || !Number.isFinite(p)) {
    throw new RangeError(`Percentile p must be between 0 and 100 (received ${String(p)})`);
  }
  if (values.length === 0) {
    return 0;
  }

  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) {
    return roundTo(sorted[0] ?? 0, 4);
  }

  const rank = (p / 100) * (sorted.length - 1);
  const lowerIdx = Math.floor(rank);
  const upperIdx = Math.ceil(rank);
  const lower = sorted[lowerIdx] ?? 0;
  const upper = sorted[upperIdx] ?? lower;

  if (lowerIdx === upperIdx) {
    return roundTo(lower, 4);
  }

  const weight = rank - lowerIdx;
  return roundTo(lower * (1 - weight) + upper * weight, 4);
}

/**
 * Result of validating an LLM output string as structured JSON.
 */
export interface JsonValidationResult {
  readonly valid: boolean;
  readonly parsed?: unknown;
  readonly missingKeys: readonly string[];
  readonly error?: string;
}

/**
 * Validate that `text` parses via `JSON.parse` and, when `requiredKeys` is
 * non-empty, represents a non-null plain object containing every required key.
 */
export function validateStructuredJson(
  text: string,
  requiredKeys: readonly string[] = [],
): JsonValidationResult {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return {
      valid: false,
      missingKeys: [...requiredKeys],
      error: 'Empty response text',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      valid: false,
      missingKeys: [...requiredKeys],
      error: err instanceof Error ? err.message : 'Invalid JSON',
    };
  }

  if (requiredKeys.length === 0) {
    return {
      valid: true,
      parsed,
      missingKeys: [],
    };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      valid: false,
      parsed,
      missingKeys: [...requiredKeys],
      error: 'Expected a JSON object for requiredKeys validation',
    };
  }

  const record = parsed as Record<string, unknown>;
  const missingKeys = requiredKeys.filter(
    (key) => !Object.prototype.hasOwnProperty.call(record, key) || record[key] === undefined,
  );

  if (missingKeys.length > 0) {
    return {
      valid: false,
      parsed,
      missingKeys,
      error: `Missing required keys: ${missingKeys.join(', ')}`,
    };
  }

  return {
    valid: true,
    parsed,
    missingKeys: [],
  };
}

/**
 * Parameters for {@link estimateRequestCostUsd}.
 */
export interface EstimateRequestCostParams {
  readonly kind: ProviderKind;
  readonly latencyMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly pricing?: LlmProviderPricing;
}

/**
 * Estimate single-request USD cost.
 *
 * - `local`: amortizes `hourlyHardwareCostUsd` over `latencyMs / 3_600_000`.
 * - `hosted`: sums input/output token charges using per-1M-token rates.
 */
export function estimateRequestCostUsd(params: EstimateRequestCostParams): number {
  const pricing = params.pricing;
  if (!pricing) {
    return 0;
  }

  if (params.kind === 'local') {
    if (pricing.hourlyHardwareCostUsd !== undefined) {
      return (Math.max(0, params.latencyMs) / 3_600_000) * pricing.hourlyHardwareCostUsd;
    }
    return 0;
  }

  const inputCost =
    (Math.max(0, params.inputTokens) / 1_000_000) *
    (pricing.inputCostPer1MTokensUsd ?? 0);
  const outputCost =
    (Math.max(0, params.outputTokens) / 1_000_000) *
    (pricing.outputCostPer1MTokensUsd ?? 0);

  return inputCost + outputCost;
}

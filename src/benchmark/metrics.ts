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

/**
 * Verdict indicating whether local GPU hosting becomes cheaper than hosted APIs
 * above the break-even request volume, or whether hosted remains cheaper even at
 * full effective capacity.
 */
export type BreakEvenVerdict =
  | 'local-cheaper-above-breakeven'
  | 'hosted-always-cheaper';

/**
 * Input parameters for {@link calculateBreakEvenVolume}.
 */
export interface BreakEvenVolumeInput {
  readonly gpuHourlyCostUsd: number;
  readonly localThroughputRps: number;
  readonly hostedCostPer1kUsd: number;
  readonly utilizationFactor?: number;
  readonly hoursPerMonth?: number;
}

/**
 * Monthly capacity, effective unit cost, break-even volume, and savings analysis
 * comparing fixed-cost local GPU hosting against pay-per-request hosted APIs.
 */
export interface BreakEvenVolumeResult {
  readonly monthlyFixedCostUsd: number;
  readonly localCapacityRequestsPerMonth: number;
  readonly localEffectiveCostPer1kAtCapacityUsd: number;
  readonly breakEvenRequestsPerMonth: number | null;
  readonly projectedMonthlySavingsAtCapacityUsd: number;
  readonly verdict: BreakEvenVerdict;
}

function assertFiniteMin(
  value: number,
  name: string,
  min: number,
  inclusive: boolean,
): void {
  const valid =
    Number.isFinite(value) && (inclusive ? value >= min : value > min);
  if (!valid) {
    const comparator = inclusive ? '>=' : '>';
    throw new RangeError(
      `${name} must be a finite number ${comparator} ${String(min)} (received ${String(value)})`,
    );
  }
}

/**
 * Compute monthly fixed GPU cost, effective local capacity, break-even request
 * volume, and projected monthly savings at capacity compared to hosted pricing.
 */
export function calculateBreakEvenVolume(
  input: BreakEvenVolumeInput,
): BreakEvenVolumeResult {
  const utilizationFactor = input.utilizationFactor ?? 1;
  const hoursPerMonth = input.hoursPerMonth ?? 730;

  assertFiniteMin(input.gpuHourlyCostUsd, 'gpuHourlyCostUsd', 0, true);
  assertFiniteMin(input.localThroughputRps, 'localThroughputRps', 0, false);
  assertFiniteMin(input.hostedCostPer1kUsd, 'hostedCostPer1kUsd', 0, true);
  assertFiniteMin(hoursPerMonth, 'hoursPerMonth', 0, false);
  if (!Number.isFinite(utilizationFactor) || utilizationFactor <= 0 || utilizationFactor > 1) {
    throw new RangeError(
      `utilizationFactor must be a finite number in (0, 1] (received ${String(utilizationFactor)})`,
    );
  }

  const monthlyFixedCostRaw = input.gpuHourlyCostUsd * hoursPerMonth;
  const localCapacityRaw =
    input.localThroughputRps * 3600 * hoursPerMonth * utilizationFactor;
  const localEffectiveCostPer1kRaw =
    (monthlyFixedCostRaw / localCapacityRaw) * 1000;
  const hostedCostAtCapacityRaw =
    (localCapacityRaw / 1000) * input.hostedCostPer1kUsd;
  const projectedSavingsRaw = hostedCostAtCapacityRaw - monthlyFixedCostRaw;

  const isHostedAlwaysCheaper =
    roundTo(localEffectiveCostPer1kRaw, 8) >= roundTo(input.hostedCostPer1kUsd, 8);

  const breakEvenRequestsPerMonth = isHostedAlwaysCheaper
    ? null
    : Math.ceil(roundTo((monthlyFixedCostRaw / input.hostedCostPer1kUsd) * 1000, 6));

  return {
    monthlyFixedCostUsd: roundTo(monthlyFixedCostRaw, 4),
    localCapacityRequestsPerMonth: Math.floor(roundTo(localCapacityRaw, 6)),
    localEffectiveCostPer1kAtCapacityUsd: roundTo(localEffectiveCostPer1kRaw, 4),
    breakEvenRequestsPerMonth,
    projectedMonthlySavingsAtCapacityUsd: roundTo(projectedSavingsRaw, 4),
    verdict: isHostedAlwaysCheaper
      ? 'hosted-always-cheaper'
      : 'local-cheaper-above-breakeven',
  };
}

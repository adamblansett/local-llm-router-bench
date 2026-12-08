import type { FetchLike } from './types.js';

/**
 * Estimate token count using a simple ~4 characters/token heuristic when
 * a provider does not report exact usage counts.
 */
export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

/**
 * Compute output throughput in tokens per second from token count and latency.
 */
export function computeTokensPerSec(outputTokens: number, latencyMs: number): number {
  if (outputTokens <= 0 || latencyMs <= 0) {
    return 0;
  }
  return Number(((outputTokens / latencyMs) * 1000).toFixed(2));
}

/**
 * Combine an optional external AbortSignal with a request timeout.
 */
export function createRequestAbortControl(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();

  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
        }, timeoutMs)
      : undefined;

  return {
    signal: controller.signal,
    cleanup: (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

/**
 * Resolve fetch implementation with a clear runtime error if unavailable.
 */
export function resolveFetch(customFetch?: FetchLike): FetchLike {
  const impl = customFetch ?? globalThis.fetch;
  if (typeof impl !== 'function') {
    throw new Error('No fetch implementation available in this runtime.');
  }
  return impl;
}

/**
 * Read response text safely on failed HTTP requests.
 */
export async function readErrorBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.slice(0, 500);
  } catch {
    return '';
  }
}

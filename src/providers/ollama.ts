import type {
  FetchLike,
  LlmGenerateOptions,
  LlmGenerateResult,
  LlmProviderAdapter,
  LlmProviderPricing,
  ProviderKind,
} from './types.js';
import {
  computeTokensPerSec,
  createRequestAbortControl,
  estimateTokenCount,
  readErrorBody,
  resolveFetch,
} from './utils.js';

/**
 * Configuration for {@link OllamaProvider}.
 */
export interface OllamaProviderConfig {
  readonly id?: string;
  readonly kind?: ProviderKind;
  readonly model: string;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly pricing?: LlmProviderPricing;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: FetchLike;
}

interface OllamaGenerateResponse {
  readonly response?: string;
  readonly prompt_eval_count?: number;
  readonly eval_count?: number;
  readonly eval_duration?: number;
  readonly error?: string;
}

/**
 * Fetch-based adapter for a local or remote Ollama `/api/generate` endpoint.
 */
export class OllamaProvider implements LlmProviderAdapter {
  public readonly id: string;
  public readonly kind: ProviderKind;
  public readonly model: string;
  public readonly pricing?: LlmProviderPricing;

  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly headers: Readonly<Record<string, string>>;
  private readonly fetchFn: FetchLike;

  public constructor(config: OllamaProviderConfig) {
    if (!config.model.trim()) {
      throw new Error('OllamaProvider requires a non-empty model.');
    }
    this.id = config.id ?? `ollama:${config.model}`;
    this.kind = config.kind ?? 'local';
    this.model = config.model;
    this.pricing = config.pricing;
    this.baseUrl = (config.baseUrl ?? 'http://127.0.0.1:11434').replace(/\/+$/, '');
    this.timeoutMs = config.timeoutMs ?? 60_000;
    this.headers = config.headers ?? {};
    this.fetchFn = resolveFetch(config.fetch);
  }

  public async generate(
    prompt: string,
    options?: LlmGenerateOptions,
  ): Promise<LlmGenerateResult> {
    const endpoint = `${this.baseUrl}/api/generate`;
    const body: Record<string, unknown> = {
      model: this.model,
      prompt,
      stream: false,
    };

    if (options?.systemPrompt !== undefined) {
      body.system = options.systemPrompt;
    }
    if (options?.jsonMode) {
      body.format = 'json';
    }

    const ollamaOptions: Record<string, number> = {};
    if (options?.temperature !== undefined) {
      ollamaOptions.temperature = options.temperature;
    }
    if (options?.maxTokens !== undefined) {
      ollamaOptions.num_predict = options.maxTokens;
    }
    if (Object.keys(ollamaOptions).length > 0) {
      body.options = ollamaOptions;
    }

    const abortControl = createRequestAbortControl(this.timeoutMs, options?.signal);
    const start = performance.now();

    try {
      const response = await this.fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...this.headers,
        },
        body: JSON.stringify(body),
        signal: abortControl.signal,
      });

      const latencyMs = Math.max(0.01, Number((performance.now() - start).toFixed(2)));

      if (!response.ok) {
        const detail = await readErrorBody(response);
        throw new Error(
          `Ollama request failed (${response.status} ${response.statusText})${detail ? `: ${detail}` : ''}`,
        );
      }

      const payload = (await response.json()) as OllamaGenerateResponse;
      if (typeof payload.error === 'string' && payload.error.length > 0) {
        throw new Error(`Ollama API error: ${payload.error}`);
      }
      if (typeof payload.response !== 'string') {
        throw new Error('Ollama response missing string "response" field.');
      }

      const inputTokens =
        typeof payload.prompt_eval_count === 'number'
          ? payload.prompt_eval_count
          : estimateTokenCount(prompt);
      const outputTokens =
        typeof payload.eval_count === 'number'
          ? payload.eval_count
          : estimateTokenCount(payload.response);

      const tokensPerSec =
        typeof payload.eval_duration === 'number' &&
        payload.eval_duration > 0 &&
        outputTokens > 0
          ? Number((outputTokens / (payload.eval_duration / 1_000_000_000)).toFixed(2))
          : computeTokensPerSec(outputTokens, latencyMs);

      return {
        text: payload.response,
        latencyMs,
        inputTokens,
        outputTokens,
        tokensPerSec,
        model: this.model,
        providerId: this.id,
      };
    } finally {
      abortControl.cleanup();
    }
  }
}

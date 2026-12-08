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
 * Configuration for {@link OpenAiCompatibleProvider}.
 */
export interface OpenAiCompatibleProviderConfig {
  readonly id?: string;
  readonly kind?: ProviderKind;
  readonly model: string;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly timeoutMs?: number;
  readonly pricing?: LlmProviderPricing;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: FetchLike;
}

interface OpenAiChatResponse {
  readonly choices?: ReadonlyArray<{
    readonly message?: {
      readonly content?: string | null;
    };
  }>;
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
  };
  readonly error?: {
    readonly message?: string;
  };
}

function buildChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) {
    return trimmed;
  }
  if (trimmed.endsWith('/v1')) {
    return `${trimmed}/chat/completions`;
  }
  return `${trimmed}/v1/chat/completions`;
}

/**
 * Fetch-based adapter for OpenAI and OpenAI-compatible `/v1/chat/completions`
 * endpoints (OpenAI, OpenRouter, Together, vLLM, LM Studio, llama.cpp server).
 */
export class OpenAiCompatibleProvider implements LlmProviderAdapter {
  public readonly id: string;
  public readonly kind: ProviderKind;
  public readonly model: string;
  public readonly pricing?: LlmProviderPricing;

  private readonly endpoint: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly headers: Readonly<Record<string, string>>;
  private readonly fetchFn: FetchLike;

  public constructor(config: OpenAiCompatibleProviderConfig) {
    if (!config.model.trim()) {
      throw new Error('OpenAiCompatibleProvider requires a non-empty model.');
    }
    this.id = config.id ?? `openai:${config.model}`;
    this.kind = config.kind ?? 'hosted';
    this.model = config.model;
    this.pricing = config.pricing;
    this.endpoint = buildChatCompletionsUrl(
      config.baseUrl ?? 'https://api.openai.com/v1',
    );
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? 60_000;
    this.headers = config.headers ?? {};
    this.fetchFn = resolveFetch(config.fetch);
  }

  public async generate(
    prompt: string,
    options?: LlmGenerateOptions,
  ): Promise<LlmGenerateResult> {
    const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
    if (options?.systemPrompt !== undefined) {
      messages.push({ role: 'system', content: options.systemPrompt });
    }
    messages.push({ role: 'user', content: prompt });

    const body: Record<string, unknown> = {
      model: this.model,
      messages,
    };
    if (options?.temperature !== undefined) {
      body.temperature = options.temperature;
    }
    if (options?.maxTokens !== undefined) {
      body.max_tokens = options.maxTokens;
    }
    if (options?.jsonMode) {
      body.response_format = { type: 'json_object' };
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...this.headers,
    };
    if (this.apiKey) {
      headers.authorization = `Bearer ${this.apiKey}`;
    }

    const abortControl = createRequestAbortControl(this.timeoutMs, options?.signal);
    const start = performance.now();

    try {
      const response = await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: abortControl.signal,
      });

      const latencyMs = Math.max(0.01, Number((performance.now() - start).toFixed(2)));

      if (!response.ok) {
        const detail = await readErrorBody(response);
        throw new Error(
          `OpenAI-compatible request failed (${response.status} ${response.statusText})${detail ? `: ${detail}` : ''}`,
        );
      }

      const payload = (await response.json()) as OpenAiChatResponse;
      if (payload.error?.message) {
        throw new Error(`OpenAI-compatible API error: ${payload.error.message}`);
      }

      const content = payload.choices?.[0]?.message?.content;
      if (typeof content !== 'string') {
        throw new Error(
          'OpenAI-compatible response missing choices[0].message.content string.',
        );
      }

      const inputTokens =
        typeof payload.usage?.prompt_tokens === 'number'
          ? payload.usage.prompt_tokens
          : estimateTokenCount(prompt);
      const outputTokens =
        typeof payload.usage?.completion_tokens === 'number'
          ? payload.usage.completion_tokens
          : estimateTokenCount(content);

      return {
        text: content,
        latencyMs,
        inputTokens,
        outputTokens,
        tokensPerSec: computeTokensPerSec(outputTokens, latencyMs),
        model: this.model,
        providerId: this.id,
      };
    } finally {
      abortControl.cleanup();
    }
  }
}

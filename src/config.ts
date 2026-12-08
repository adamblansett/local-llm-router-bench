import type { BenchmarkOptions, BenchmarkPromptInput } from './benchmark/runner.js';
import { MockBenchmarkProvider } from './providers/mock.js';
import { OllamaProvider } from './providers/ollama.js';
import { OpenAiCompatibleProvider } from './providers/openai-compatible.js';
import type {
  FetchLike,
  LlmProviderAdapter,
  LlmProviderPricing,
  ProviderKind,
} from './providers/types.js';

/**
 * Config entry for an offline mock benchmark provider.
 */
export interface MockProviderConfigEntry {
  readonly kind: 'mock';
  readonly id: string;
  readonly model: string;
  readonly providerKind?: ProviderKind;
  readonly deployment?: ProviderKind;
  readonly pricing?: LlmProviderPricing;
  readonly latencyMs?: number;
  readonly latenciesMs?: readonly number[];
  readonly tokensPerSec?: number;
  readonly outputTokens?: number;
  readonly jsonValidityRate?: number;
  readonly errorRate?: number;
  readonly failOnCallIndices?: readonly number[];
  readonly errorMessage?: string;
  readonly responseKeys?: readonly string[];
  readonly responses?: readonly string[];
}

/**
 * Config entry for an Ollama provider.
 */
export interface OllamaProviderConfigEntry {
  readonly kind: 'ollama';
  readonly id?: string;
  readonly model: string;
  readonly providerKind?: ProviderKind;
  readonly deployment?: ProviderKind;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly pricing?: LlmProviderPricing;
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * Config entry for an OpenAI-compatible provider.
 */
export interface OpenAiCompatibleProviderConfigEntry {
  readonly kind: 'openai-compatible';
  readonly id?: string;
  readonly model: string;
  readonly providerKind?: ProviderKind;
  readonly deployment?: ProviderKind;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly apiKeyEnv?: string;
  readonly timeoutMs?: number;
  readonly pricing?: LlmProviderPricing;
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * Supported provider config entries in a benchmark JSON file.
 */
export type BenchmarkProviderConfigEntry =
  | MockProviderConfigEntry
  | OllamaProviderConfigEntry
  | OpenAiCompatibleProviderConfigEntry;

/**
 * Top-level schema for CLI benchmark configuration JSON files.
 */
export interface BenchmarkConfigFile {
  readonly providers: readonly BenchmarkProviderConfigEntry[];
  readonly prompts: readonly BenchmarkPromptInput[];
  readonly requiredKeys?: readonly string[];
  readonly jsonMode?: boolean;
  readonly systemPrompt?: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly concurrency?: number;
}

export interface InstantiateConfigDeps {
  readonly fetch?: FetchLike;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parse and validate a JSON string into a {@link BenchmarkConfigFile}.
 */
export function parseBenchmarkConfig(rawJson: string): BenchmarkConfigFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error(
      `Invalid benchmark config JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!isRecord(parsed)) {
    throw new Error('Benchmark config must be a JSON object.');
  }

  if (!Array.isArray(parsed.providers) || parsed.providers.length === 0) {
    throw new Error('Benchmark config requires a non-empty "providers" array.');
  }

  if (!Array.isArray(parsed.prompts) || parsed.prompts.length === 0) {
    throw new Error('Benchmark config requires a non-empty "prompts" array.');
  }

  for (let i = 0; i < parsed.providers.length; i++) {
    const entry = parsed.providers[i];
    if (!isRecord(entry)) {
      throw new Error(`Provider at index ${i} must be an object.`);
    }
    const kind = entry.kind;
    if (kind !== 'mock' && kind !== 'ollama' && kind !== 'openai-compatible') {
      throw new Error(
        `Provider at index ${i} has unsupported kind "${String(kind)}". Expected "mock", "ollama", or "openai-compatible".`,
      );
    }
    if (typeof entry.model !== 'string' || entry.model.trim().length === 0) {
      throw new Error(`Provider at index ${i} requires a non-empty "model" string.`);
    }
    if (kind === 'mock' && (typeof entry.id !== 'string' || entry.id.trim().length === 0)) {
      throw new Error(`Mock provider at index ${i} requires a non-empty "id" string.`);
    }
  }

  return parsed as unknown as BenchmarkConfigFile;
}

/**
 * Instantiate {@link LlmProviderAdapter} instances and {@link BenchmarkOptions}
 * from a parsed {@link BenchmarkConfigFile}.
 */
export function buildBenchmarkFromConfig(
  config: BenchmarkConfigFile,
  deps: InstantiateConfigDeps = {},
): {
  providers: LlmProviderAdapter[];
  prompts: readonly BenchmarkPromptInput[];
  options: BenchmarkOptions;
} {
  const env = deps.env ?? process.env;

  const providers: LlmProviderAdapter[] = config.providers.map((entry) => {
    if (entry.kind === 'mock') {
      return new MockBenchmarkProvider({
        id: entry.id,
        kind: entry.providerKind ?? entry.deployment ?? 'local',
        model: entry.model,
        pricing: entry.pricing,
        latencyMs: entry.latencyMs,
        latenciesMs: entry.latenciesMs,
        tokensPerSec: entry.tokensPerSec,
        outputTokens: entry.outputTokens,
        jsonValidityRate: entry.jsonValidityRate,
        errorRate: entry.errorRate,
        failOnCallIndices: entry.failOnCallIndices,
        errorMessage: entry.errorMessage,
        responseKeys: entry.responseKeys ?? config.requiredKeys,
        responses: entry.responses,
      });
    }

    if (entry.kind === 'ollama') {
      return new OllamaProvider({
        id: entry.id,
        kind: entry.providerKind ?? entry.deployment ?? 'local',
        model: entry.model,
        baseUrl: entry.baseUrl,
        timeoutMs: entry.timeoutMs,
        pricing: entry.pricing,
        headers: entry.headers,
        fetch: deps.fetch,
      });
    }

    const resolvedApiKey =
      entry.apiKey ?? (entry.apiKeyEnv ? env[entry.apiKeyEnv] : undefined);

    return new OpenAiCompatibleProvider({
      id: entry.id,
      kind: entry.providerKind ?? entry.deployment ?? 'hosted',
      model: entry.model,
      baseUrl: entry.baseUrl,
      apiKey: resolvedApiKey,
      timeoutMs: entry.timeoutMs,
      pricing: entry.pricing,
      headers: entry.headers,
      fetch: deps.fetch,
    });
  });

  const options: BenchmarkOptions = {
    requiredKeys: config.requiredKeys,
    jsonMode: config.jsonMode,
    systemPrompt: config.systemPrompt,
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    concurrency: config.concurrency,
  };

  return {
    providers,
    prompts: config.prompts,
    options,
  };
}

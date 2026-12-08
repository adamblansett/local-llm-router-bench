#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatBenchmarkJson, formatBenchmarkMarkdown } from './benchmark/format.js';
import { runBenchmark } from './benchmark/runner.js';
import { buildBenchmarkFromConfig, parseBenchmarkConfig } from './config.js';
import type { FetchLike } from './providers/types.js';

/**
 * Injectable I/O surface for testing {@link runCli}.
 */
export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly readFile?: (filePath: string) => Promise<string>;
  readonly fetch?: FetchLike;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export type OutputFormat = 'markdown' | 'json';

const HELP_TEXT = `llm-router-bench v0.1.0

Usage:
  llm-router-bench run --config <bench.json> [--format markdown|json]

Options:
  --config <path>          Path to benchmark JSON configuration file
  --format <markdown|json> Output format (default: markdown)
  -h, --help               Show this help message
  -v, --version            Show version
`;

interface ParsedRunArgs {
  readonly command: 'run' | 'help' | 'version';
  readonly configPath?: string;
  readonly format: OutputFormat;
}

function parseArgs(argv: readonly string[]): ParsedRunArgs {
  if (argv.length === 0) {
    return { command: 'help', format: 'markdown' };
  }

  let command: 'run' | 'help' | 'version' | undefined;
  let configPath: string | undefined;
  let format: OutputFormat = 'markdown';

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) {
      continue;
    }

    if (token === '-h' || token === '--help') {
      return { command: 'help', format };
    }
    if (token === '-v' || token === '--version') {
      return { command: 'version', format };
    }
    if (token === 'run' && command === undefined) {
      command = 'run';
      continue;
    }
    if (token === '--config' || token === '-c') {
      const value = argv[++i];
      if (!value) {
        throw new Error(`Missing value after ${token}.`);
      }
      configPath = value;
      continue;
    }
    if (token.startsWith('--config=')) {
      configPath = token.slice('--config='.length);
      if (!configPath) {
        throw new Error('Missing value for --config=.');
      }
      continue;
    }
    if (token === '--format' || token === '-f') {
      const value = argv[++i];
      if (value !== 'markdown' && value !== 'json') {
        throw new Error(
          `Invalid --format value "${String(value)}". Expected "markdown" or "json".`,
        );
      }
      format = value;
      continue;
    }
    if (token.startsWith('--format=')) {
      const value = token.slice('--format='.length);
      if (value !== 'markdown' && value !== 'json') {
        throw new Error(
          `Invalid --format value "${value}". Expected "markdown" or "json".`,
        );
      }
      format = value;
      continue;
    }

    throw new Error(`Unknown argument: ${token}`);
  }

  if (command !== 'run') {
    throw new Error('Expected "run" subcommand. Run with --help for usage.');
  }
  if (!configPath) {
    throw new Error('Missing required --config <bench.json> flag.');
  }

  return {
    command: 'run',
    configPath,
    format,
  };
}

const defaultIo: CliIo = {
  stdout: (text: string): void => {
    process.stdout.write(text);
  },
  stderr: (text: string): void => {
    process.stderr.write(text);
  },
};

/**
 * Execute the `llm-router-bench` CLI with explicit arguments and I/O hooks.
 * Returns an exit code (`0` on success, `1` on error).
 */
export async function runCli(
  argv: readonly string[],
  io: CliIo = defaultIo,
): Promise<number> {
  let parsed: ParsedRunArgs;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    io.stderr(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  if (parsed.command === 'help') {
    io.stdout(HELP_TEXT);
    return 0;
  }

  if (parsed.command === 'version') {
    io.stdout('0.1.0\n');
    return 0;
  }

  const readFileFn =
    io.readFile ?? ((filePath: string): Promise<string> => readFile(filePath, 'utf8'));

  try {
    const resolvedPath = path.resolve(parsed.configPath ?? '');
    const rawConfig = await readFileFn(resolvedPath);
    const config = parseBenchmarkConfig(rawConfig);
    const { providers, prompts, options } = buildBenchmarkFromConfig(config, {
      fetch: io.fetch,
      env: io.env,
    });
    const report = await runBenchmark(providers, prompts, options);

    if (parsed.format === 'json') {
      io.stdout(`${formatBenchmarkJson(report, true)}\n`);
    } else {
      io.stdout(formatBenchmarkMarkdown(report));
    }

    return 0;
  } catch (err) {
    io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

function isMainModule(): boolean {
  if (process.env.VITEST) {
    return false;
  }
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    const resolvedEntry = realpathSync(path.resolve(entry));
    const resolvedSelf = realpathSync(fileURLToPath(import.meta.url));
    return resolvedEntry === resolvedSelf;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const exitCode = await runCli(process.argv.slice(2));
  process.exitCode = exitCode;
}

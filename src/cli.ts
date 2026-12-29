#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatBenchmarkCsv,
  formatBenchmarkJson,
  formatBenchmarkMarkdown,
  formatBreakEvenMarkdown,
} from './benchmark/format.js';
import {
  calculateBreakEvenVolume,
  type BreakEvenVolumeInput,
} from './benchmark/metrics.js';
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

export type OutputFormat = 'markdown' | 'json' | 'csv';
export type BreakEvenOutputFormat = 'markdown' | 'json';

const HELP_TEXT = `llm-router-bench v0.2.0

Usage:
  llm-router-bench run --config <bench.json> [--format markdown|json|csv]
  llm-router-bench breakeven --gpu-hourly <num> --rps <num> --hosted-per-1k <num> [--utilization 0.5] [--format json|markdown]

Commands:
  run                      Run a benchmark suite from a JSON config file
  breakeven                Compute monthly local GPU vs. hosted API break-even volume

Options (run):
  --config <path>                Path to benchmark JSON configuration file
  --format <markdown|json|csv>   Output format (default: markdown)

Options (breakeven):
  --gpu-hourly <num>             Local GPU hourly cost in USD
  --rps <num>                    Sustained local throughput in requests/sec
  --hosted-per-1k <num>          Hosted API cost per 1,000 requests in USD
  --utilization <0..1>           Effective GPU utilization factor in (0, 1] (default: 1)
  --hours-per-month <num>        Operating hours per month (default: 730)
  --format <markdown|json>       Output format (default: markdown)

Global Options:
  -h, --help                     Show this help message
  -v, --version                  Show version
`;

type ParsedCliCommand =
  | { readonly command: 'help' }
  | { readonly command: 'version' }
  | {
      readonly command: 'run';
      readonly configPath: string;
      readonly format: OutputFormat;
    }
  | {
      readonly command: 'breakeven';
      readonly input: BreakEvenVolumeInput;
      readonly format: BreakEvenOutputFormat;
    };

function consumeFlagValue(
  argv: readonly string[],
  index: number,
  flagNames: readonly string[],
): { readonly matched: boolean; readonly value?: string; readonly nextIndex: number } {
  const token = argv[index];
  if (token === undefined) {
    return { matched: false, nextIndex: index };
  }

  for (const name of flagNames) {
    if (token === name) {
      const value = argv[index + 1];
      if (!value) {
        throw new Error(`Missing value after ${token}.`);
      }
      return { matched: true, value, nextIndex: index + 1 };
    }
    if (name.startsWith('--') && token.startsWith(`${name}=`)) {
      const value = token.slice(name.length + 1);
      if (!value) {
        throw new Error(`Missing value for ${name}=.`);
      }
      return { matched: true, value, nextIndex: index };
    }
  }

  return { matched: false, nextIndex: index };
}

function parseFiniteNumber(raw: string, flagName: string): number {
  const parsed = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(parsed)) {
    throw new Error(`Invalid numeric value for ${flagName}: "${raw}".`);
  }
  return parsed;
}

function parseRunFormat(value: string): OutputFormat {
  if (value !== 'markdown' && value !== 'json' && value !== 'csv') {
    throw new Error(
      `Invalid --format value "${value}". Expected "markdown", "json", or "csv".`,
    );
  }
  return value;
}

function parseBreakEvenFormat(value: string): BreakEvenOutputFormat {
  if (value !== 'markdown' && value !== 'json') {
    throw new Error(
      `Invalid --format value "${value}". Expected "markdown" or "json".`,
    );
  }
  return value;
}

function parseRunArgs(argv: readonly string[]): ParsedCliCommand {
  let configPath: string | undefined;
  let format: OutputFormat = 'markdown';

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) {
      continue;
    }
    if (token === '-h' || token === '--help') {
      return { command: 'help' };
    }
    if (token === '-v' || token === '--version') {
      return { command: 'version' };
    }

    const configFlag = consumeFlagValue(argv, i, ['--config', '-c']);
    if (configFlag.matched) {
      configPath = configFlag.value;
      i = configFlag.nextIndex;
      continue;
    }

    const formatFlag = consumeFlagValue(argv, i, ['--format', '-f']);
    if (formatFlag.matched) {
      format = parseRunFormat(formatFlag.value ?? '');
      i = formatFlag.nextIndex;
      continue;
    }

    throw new Error(`Unknown argument: ${token}`);
  }

  if (!configPath) {
    throw new Error('Missing required --config <bench.json> flag.');
  }

  return { command: 'run', configPath, format };
}

function parseBreakEvenArgs(argv: readonly string[]): ParsedCliCommand {
  let gpuHourlyCostUsd: number | undefined;
  let localThroughputRps: number | undefined;
  let hostedCostPer1kUsd: number | undefined;
  let utilizationFactor: number | undefined;
  let hoursPerMonth: number | undefined;
  let format: BreakEvenOutputFormat = 'markdown';

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) {
      continue;
    }
    if (token === '-h' || token === '--help') {
      return { command: 'help' };
    }
    if (token === '-v' || token === '--version') {
      return { command: 'version' };
    }

    const gpuFlag = consumeFlagValue(argv, i, ['--gpu-hourly']);
    if (gpuFlag.matched) {
      gpuHourlyCostUsd = parseFiniteNumber(gpuFlag.value ?? '', '--gpu-hourly');
      i = gpuFlag.nextIndex;
      continue;
    }

    const rpsFlag = consumeFlagValue(argv, i, ['--rps']);
    if (rpsFlag.matched) {
      localThroughputRps = parseFiniteNumber(rpsFlag.value ?? '', '--rps');
      i = rpsFlag.nextIndex;
      continue;
    }

    const hostedFlag = consumeFlagValue(argv, i, ['--hosted-per-1k']);
    if (hostedFlag.matched) {
      hostedCostPer1kUsd = parseFiniteNumber(hostedFlag.value ?? '', '--hosted-per-1k');
      i = hostedFlag.nextIndex;
      continue;
    }

    const utilFlag = consumeFlagValue(argv, i, ['--utilization']);
    if (utilFlag.matched) {
      utilizationFactor = parseFiniteNumber(utilFlag.value ?? '', '--utilization');
      i = utilFlag.nextIndex;
      continue;
    }

    const hoursFlag = consumeFlagValue(argv, i, ['--hours-per-month']);
    if (hoursFlag.matched) {
      hoursPerMonth = parseFiniteNumber(hoursFlag.value ?? '', '--hours-per-month');
      i = hoursFlag.nextIndex;
      continue;
    }

    const formatFlag = consumeFlagValue(argv, i, ['--format', '-f']);
    if (formatFlag.matched) {
      format = parseBreakEvenFormat(formatFlag.value ?? '');
      i = formatFlag.nextIndex;
      continue;
    }

    throw new Error(`Unknown argument: ${token}`);
  }

  if (gpuHourlyCostUsd === undefined) {
    throw new Error('Missing required --gpu-hourly <num> flag.');
  }
  if (localThroughputRps === undefined) {
    throw new Error('Missing required --rps <num> flag.');
  }
  if (hostedCostPer1kUsd === undefined) {
    throw new Error('Missing required --hosted-per-1k <num> flag.');
  }

  return {
    command: 'breakeven',
    input: {
      gpuHourlyCostUsd,
      localThroughputRps,
      hostedCostPer1kUsd,
      utilizationFactor,
      hoursPerMonth,
    },
    format,
  };
}

function parseArgs(argv: readonly string[]): ParsedCliCommand {
  if (argv.length === 0) {
    return { command: 'help' };
  }

  const first = argv[0];
  if (first === '-h' || first === '--help') {
    return { command: 'help' };
  }
  if (first === '-v' || first === '--version') {
    return { command: 'version' };
  }
  if (first === 'run') {
    return parseRunArgs(argv.slice(1));
  }
  if (first === 'breakeven') {
    return parseBreakEvenArgs(argv.slice(1));
  }

  throw new Error(
    'Expected "run" or "breakeven" subcommand. Run with --help for usage.',
  );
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
  let parsed: ParsedCliCommand;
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
    io.stdout('0.2.0\n');
    return 0;
  }

  if (parsed.command === 'breakeven') {
    try {
      const result = calculateBreakEvenVolume(parsed.input);
      if (parsed.format === 'json') {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(formatBreakEvenMarkdown(result, parsed.input));
      }
      return 0;
    } catch (err) {
      io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }

  const readFileFn =
    io.readFile ?? ((filePath: string): Promise<string> => readFile(filePath, 'utf8'));

  try {
    const resolvedPath = path.resolve(parsed.configPath);
    const rawConfig = await readFileFn(resolvedPath);
    const config = parseBenchmarkConfig(rawConfig);
    const { providers, prompts, options } = buildBenchmarkFromConfig(config, {
      fetch: io.fetch,
      env: io.env,
    });
    const report = await runBenchmark(providers, prompts, options);

    if (parsed.format === 'json') {
      io.stdout(`${formatBenchmarkJson(report, true)}\n`);
    } else if (parsed.format === 'csv') {
      io.stdout(formatBenchmarkCsv(report));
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

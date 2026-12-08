import type { BreakEvenVolumeInput, BreakEvenVolumeResult } from './metrics.js';
import type { BenchmarkReport } from './runner.js';

/**
 * Format a {@link BenchmarkReport} as a readable Markdown summary and comparison table.
 */
export function formatBenchmarkMarkdown(report: BenchmarkReport): string {
  const lines: string[] = [
    '# Local vs. Hosted LLM Benchmark Report',
    '',
    `- Timestamp: ${report.timestamp}`,
    `- Prompts: ${report.promptCount}`,
    `- Required JSON keys: ${
      report.requiredKeys.length > 0 ? report.requiredKeys.join(', ') : '(any valid JSON)'
    }`,
    `- Fastest p95: ${report.fastestP95ProviderId ?? 'n/a'}`,
    `- Lowest cost / 1k: ${report.cheapestProviderId ?? 'n/a'}`,
    `- Highest JSON adherence: ${report.highestJsonAdherenceProviderId ?? 'n/a'}`,
    '',
    '| Provider | Kind | Model | p50 (ms) | p95 (ms) | p99 (ms) | Tok/s | JSON Valid (%) | Cost / 1k ($) | Errors (%) |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const p of report.providers) {
    lines.push(
      `| ${p.providerId} | ${p.kind} | ${p.model} | ${p.latencyMs.p50.toFixed(2)} | ${p.latencyMs.p95.toFixed(2)} | ${p.latencyMs.p99.toFixed(2)} | ${p.tokensPerSec.mean.toFixed(2)} | ${p.jsonAdherencePct.toFixed(2)} | ${p.estimatedCostPer1kRequestsUsd.toFixed(4)} | ${p.errorRatePct.toFixed(2)} |`,
    );
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Serialize a {@link BenchmarkReport} as JSON.
 */
export function formatBenchmarkJson(report: BenchmarkReport, pretty = true): string {
  return JSON.stringify(report, null, pretty ? 2 : 0);
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

const CSV_HEADERS = [
  'providerId',
  'kind',
  'model',
  'totalRequests',
  'successfulRequests',
  'failedRequests',
  'errorRatePct',
  'latencyMinMs',
  'latencyMeanMs',
  'latencyP50Ms',
  'latencyP95Ms',
  'latencyP99Ms',
  'latencyMaxMs',
  'tokensPerSecMean',
  'tokensPerSecMin',
  'tokensPerSecMax',
  'totalInputTokens',
  'totalOutputTokens',
  'jsonAdherencePct',
  'validJsonCount',
  'estimatedCostPer1kRequestsUsd',
  'totalCostUsd',
] as const;

/**
 * Serialize a {@link BenchmarkReport} as RFC 4180 CSV with one row per provider.
 */
export function formatBenchmarkCsv(report: BenchmarkReport): string {
  const rows: string[] = [CSV_HEADERS.join(',')];

  for (const p of report.providers) {
    const cells: Array<string | number> = [
      p.providerId,
      p.kind,
      p.model,
      p.totalRequests,
      p.successfulRequests,
      p.failedRequests,
      p.errorRatePct,
      p.latencyMs.min,
      p.latencyMs.mean,
      p.latencyMs.p50,
      p.latencyMs.p95,
      p.latencyMs.p99,
      p.latencyMs.max,
      p.tokensPerSec.mean,
      p.tokensPerSec.min,
      p.tokensPerSec.max,
      p.totalInputTokens,
      p.totalOutputTokens,
      p.jsonAdherencePct,
      p.validJsonCount,
      p.estimatedCostPer1kRequestsUsd,
      p.totalCostUsd,
    ];
    rows.push(cells.map(escapeCsvCell).join(','));
  }

  return `${rows.join('\n')}\n`;
}

/**
 * Format a {@link BreakEvenVolumeResult} as a readable Markdown report.
 */
export function formatBreakEvenMarkdown(
  result: BreakEvenVolumeResult,
  input?: BreakEvenVolumeInput,
): string {
  const lines: string[] = ['# Local GPU vs. Hosted API Break-Even Analysis', ''];

  if (input) {
    lines.push(
      `- GPU hourly cost: $${input.gpuHourlyCostUsd.toFixed(4)}/hr`,
      `- Local throughput: ${input.localThroughputRps} req/s`,
      `- Hosted cost / 1k requests: $${input.hostedCostPer1kUsd.toFixed(4)}`,
      `- Utilization factor: ${input.utilizationFactor ?? 1}`,
      `- Hours / month: ${input.hoursPerMonth ?? 730}`,
      '',
    );
  }

  lines.push(
    '| Metric | Value |',
    '| --- | ---: |',
    `| Verdict | ${result.verdict} |`,
    `| Monthly fixed GPU cost (USD) | $${result.monthlyFixedCostUsd.toFixed(4)} |`,
    `| Local capacity (requests/month) | ${result.localCapacityRequestsPerMonth.toLocaleString('en-US')} |`,
    `| Local effective cost / 1k at capacity (USD) | $${result.localEffectiveCostPer1kAtCapacityUsd.toFixed(4)} |`,
    `| Break-even volume (requests/month) | ${
      result.breakEvenRequestsPerMonth === null
        ? 'n/a (hosted always cheaper)'
        : result.breakEvenRequestsPerMonth.toLocaleString('en-US')
    } |`,
    `| Projected monthly savings at capacity (USD) | $${result.projectedMonthlySavingsAtCapacityUsd.toFixed(4)} |`,
  );

  return `${lines.join('\n')}\n`;
}

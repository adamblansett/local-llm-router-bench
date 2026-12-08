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

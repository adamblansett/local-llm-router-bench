# Changelog

All notable changes to `@adamblansett/local-llm-router-bench` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-29

### Added

- Added `.github/workflows/publish-npm.yml` for Node 24 npm release publishing with OIDC Trusted Publishing (`id-token: write`, `npm >= 11.5.1` check), SLSA `--provenance` attestations, idempotent version checks, and optional `NPM_TOKEN` fallback.

### Changed

- Bumped package version to `0.2.0`.
- Updated CLI/SARIF reported version metadata to `0.2.0`.

## [0.1.0] - 2026-12-08

### Added

- **Benchmark Runner & Metrics**: `runBenchmark`, `percentile` (`p50`, `p95`, `p99`), `validateStructuredJson` (`requiredKeys` enforcement), `estimateRequestCostUsd`, and `calculateBreakEvenVolume` for monthly local GPU vs. hosted API break-even modeling.
- **Providers**: Zero-dependency `OllamaProvider`, `OpenAiCompatibleProvider`, and deterministic `MockBenchmarkProvider` (with `fixtures/offline-bench.json` for offline dry runs).
- **Policy-Driven Router**: `createLlmRouter` supporting `cost-first`, `latency-first` (EWMA latency tracking), and `local-with-hosted-fallback` (automatic fallback on error, `maxLatencyMs` breach, or invalid structured JSON).
- **Report Formatters**: `formatBenchmarkMarkdown`, `formatBenchmarkJson`, `formatBenchmarkCsv` (RFC 4180 CSV export), and `formatBreakEvenMarkdown`.
- **CLI (`llm-router-bench`)**: `run --config <bench.json> [--format markdown|json|csv]` and `breakeven --gpu-hourly <num> --rps <num> --hosted-per-1k <num> [--utilization 0.5] [--hours-per-month 730] [--format json|markdown]`.
- **Community & Security Docs**: Added `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, and MIT `LICENSE`.

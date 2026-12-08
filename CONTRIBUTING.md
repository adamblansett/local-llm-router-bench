# Contributing to `@adamblansett/local-llm-router-bench`

Thank you for your interest in improving `@adamblansett/local-llm-router-bench`!

## Development Setup

Requirements:

- Node.js `>=20.0.0`
- npm

Clone the repository and install dev dependencies:

```bash
npm install
```

## Verification Checks

Run the full verification suite before opening a pull request:

```bash
npm run lint
npm run typecheck
npm run build
npm test
npm pack --dry-run
```

## Testing Guidelines

- **Keep unit and CLI tests 100% offline.** Never require live API keys, Ollama daemons, or external network requests in Vitest tests.
- Use `MockBenchmarkProvider` or inject mock `fetch` / `CliIo` dependencies when testing HTTP providers and CLI commands.
- Maintain strict TypeScript compatibility (`strict: true`, `noUncheckedIndexedAccess: true`) and ESLint rules (no `any`, use inline `type` imports).

## Submitting Changes

1. Create a focused feature or fix branch.
2. Add or update unit tests in `tests/` covering new behaviors and edge cases.
3. Update `README.md` and `CHANGELOG.md` if public APIs or CLI flags change.
4. Ensure `npm run lint`, `npm run typecheck`, `npm run build`, and `npm test` all pass cleanly.

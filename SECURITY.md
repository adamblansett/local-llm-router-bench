# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 0.1.x   | :white_check_mark: |

## Reporting a Vulnerability

If you discover a security vulnerability in `@adamblansett/local-llm-router-bench`, please do **not** open a public GitHub issue.

Instead, report it privately via GitHub Security Advisories on the repository (`https://github.com/adamblansett/local-llm-router-bench/security/advisories/new`) or contact the maintainer directly with:

- A description of the vulnerability and potential impact
- Steps to reproduce or a minimal proof of concept
- Affected version(s)

You can expect an acknowledgment within 72 hours and a coordinated fix/disclosure plan once verified.

## Security Design Notes

- **Zero runtime dependencies**: Reduces third-party supply-chain exposure.
- **No hardcoded credentials in config files**: Benchmark configs support `apiKeyEnv` so API keys are read from environment variables at runtime rather than committed in JSON files.
- **No telemetry**: The library and CLI never collect usage analytics or contact endpoints outside the providers you explicitly configure.

# Orimset

Orimset is a planned CMS with a Go API, Vue and Nuxt rendering, PostgreSQL per installation and Caddy at the edge. This repository starts with quality controls. There is no application or deployment target yet.

## Configuration checks

Run `make verify` from this directory with Go 1.27, Node.js 26 and Python 3.11 or later. The first run needs access to Go modules. GitHub Actions runs the same target on pull requests to main, pushes to main and manual dispatch.

The target checks workflow syntax with actionlint, validates the golangci-lint configuration against its schema, checks JavaScript syntax and parses the jscpd, Ruff and SQLFluff settings. Application linting, tests, image audits and cloud analysis require their respective sources or services.

## Applying the rules

- Go modules use the root `.golangci.yml`, including tests. Run `golangci-lint run ./...` in each module.
- Extend the Nuxt flat config with `eslint.rules.mjs` after registering Vue and SonarJS. Run ESLint with zero warnings and check TypeScript separately.
- Lint PostgreSQL migrations with `sqlfluff lint --config .sqlfluff --disregard-sqlfluffignores --disable-noqa` and explicit migration paths.
- Run Ruff on Python tooling and jscpd with `.jscpd.json` on source directories. The duplication threshold is zero for matches of at least 10 lines and 80 tokens.

Keep the build independent of private documentation, design references, local credentials and generated analyzer state.

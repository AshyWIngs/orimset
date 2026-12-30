# Orimset

Orimset is a planned CMS with a Go API, Vue and Nuxt rendering, PostgreSQL per installation and Caddy at the edge. This repository contains quality checks. There is no application or deployment target yet.

## Verification

Use a standalone Git checkout with Go 1.27, a C compiler for the race detector, Node.js 26.7 or later in the 26.x series, npm and Python 3.11+ with venv. Keep the build independent of private documentation, local credentials and generated analyzer state.

```sh
make setup
make verify
```

Run setup on a fresh checkout and after dependency changes. It installs the locked npm tools and the pinned Python tools in `.venv`. The first run needs registry and Go module access.

[GitHub Actions](.github/workflows/verify.yml) runs both targets and `npm audit --audit-level=high` on pull requests to main, pushes to main and manual dispatch. A failed command blocks the check.

## Quality gate

- Check workflows with actionlint and validate [.golangci.yml](.golangci.yml). For every Go module, run gofmt, vet, golangci-lint and tests with the race detector. A Go source outside a module fails verification.
- Run [ESLint](eslint.config.mjs) with zero warnings on JS, TypeScript and Vue, including essential template rules. Validate standalone HTML with [HTML-Validate](.htmlvalidate.json) and CSS with [Stylelint](.stylelintrc.json), including each inline CSS block in Vue.
- Check Python formatting and lint with [Ruff](ruff.toml). Check PostgreSQL with [SQLFluff](.sqlfluff) with ignore files and inline noqa disabled.
- Enforce [source limits](#source-limits). Limit nesting to four blocks in Python and web scripts. In Go, nestif reports nested conditional complexity from 5. See [web rules](eslint.rules.mjs) for function limits.
- [jscpd](.jscpd.json) allows zero duplication for matches of at least 10 lines and 80 tokens.
- Go packages under a `public` path segment cannot depend on `admin` or `studio` packages in their own module, including transitively. In `public/` and `portal/` trees ESLint rejects direct private imports, re-exports and literal require or import calls. Check resolved aliases, shared code and public bundles when adding consumers.
- Run [policy tests](checks/) and require at least 80% line coverage of new or changed executable code. In `checks/`, diff-cover evaluates Python and Node.js reports separately, excluding tests. It compares against the PR base, the previous push tip or locally `origin/main`. Use `make verify BASE_REF=<commit>` for another base. A diff without measurable lines gives no coverage evidence.

Add coverage reports and checks for new runtimes with their first implementation. Include Go coverage, OpenAPI and SDK consumer checks, TypeScript type checking, a Nuxt build and SSR checks as those sources appear. The local checks do not establish cloud Quality Gate status.

## Source limits

| Source | Maximum columns | Maximum lines per file |
| --- | ---: | ---: |
| Go, JS, TypeScript, JSX, TSX | 100 | 700 |
| Python | 88 | 700 |
| Vue, HTML, CSS | 100 | 400 |
| PostgreSQL migrations and other SQL files | 80 | 400 |

[Prettier](.prettierrc.json) targets 80 columns for web files. [The size check](checks/verify.py) enforces the limits even for literals and comments. It counts Unicode code points with four-column tab stops, including indentation. Blank lines count toward file size. Tests use the same limits.

Use one attribute per line on multi-attribute elements. Keep CSS declarations on separate lines and split migrations by domain while preserving transactional units. Extract long templates and structured data into readable components or resources. Keep generated bundles out of source directories.

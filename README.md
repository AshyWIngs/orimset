# Orimset

Orimset provides a read-only Content API for published translations, a generated
TypeScript client, a Nuxt article reader and a [UI style library](ui/README.md).

## Local Content API

Install the [verification tools](#verification) and PostgreSQL **server** binaries
(16 or 17, including `initdb`, `pg_ctl`, `psql` and `pg_dump`), curl and OpenSSL.
Use a non-root shell on Linux or macOS. Put the matching server bin directory
first on PATH, e.g. `export PATH="/usr/lib/postgresql/16/bin:$PATH"` on Ubuntu
or `export PATH="$(brew --prefix postgresql@17)/bin:$PATH"` on macOS.

```sh
make setup
make preview
```

Open the printed loopback URL ending in `/docs`. Expand **Read a published
translation**, choose **Try it out**, enter `articles`, `wiosna`, `pl` and
choose **Execute**. Expect a Polish title and body and an explicit null summary.
Try `en` for the same address (404), `news` with `pl` for another collection
or `articles/lato` with `pl` for a different model.

In a second terminal set `API_URL` to the printed origin without `/docs`.

```sh
curl --noproxy 127.0.0.1 -i "$API_URL/api/v1/content/articles/wiosna?locale=pl"
make sdk API_URL="$API_URL"
```

Huma generates Swagger UI and OpenAPI 3.1 from the Go operation. The renderer
uses local assets matching its integrity hashes. The pinned generator consumes
`/openapi.json`, writes `sdk/public/generated` and compiles the client and type
declarations to `sdk/public/dist`. Set `baseUrl` when calling `readContent`.
Use field keys, preserve order and skip unfamiliar types as in the
[independent reader](sdk/consumer/public/reader.ts).

Supply exactly one `locale` of two or three lowercase ASCII letters. JSON errors
carry a stable `code`. Correct invalid requests (400, `invalid_request`).
Treat unavailable translations as missing (404, `content_not_found`) without
language fallback. Offer a retry for 503 (`storage_unavailable`).

Stop preview with Ctrl+C. Each invocation creates a private temporary cluster
under `/tmp`, listens on a Unix socket only, and stops and removes its own
cluster on exit. No external database configuration is needed. The cluster
uses local trust inside its private directory. Goose runs forward-only as
`content_owner`. A separate fixture role loads synthetic data. The API role
can read only the public view. This harness is for local testing.

`make content` runs the database, HTTP and TypeScript integration checks in
a fresh cluster, including interruption and recovery. It compares two generated
clients, validates responses against the live schema and records coverage.

## Article reader

Keep the preview running and generate the SDK as above. From the checkout root:

```sh
make portal
NUXT_API_URL="$API_URL" NITRO_HOST=127.0.0.1 NITRO_PORT=3303 node web/.output/server/index.mjs
```

Open [Wiosna](http://127.0.0.1:3303/pl/articles/wiosna) or
[Lato](http://127.0.0.1:3303/pl/articles/lato), including with JavaScript off.
The route is `/:locale/articles/:slug`. The server reads only the configured
Content API origin, using the public SDK without browser credentials. Use a
trusted origin, without a path or credentials. Keep the local preview on loopback.
A translation needs its own published address. English at the Wiosna address
returns 404 in the initial fixture. Stop the API to see 503 with a retry link.
Stop Nuxt with Ctrl+C. A new API preview has its own port.

## Verification

Use a standalone Git checkout with Go 1.27.5, a C compiler for the race detector, Node.js 26.15.1 LTS, npm, Bash, jq, Python 3.15.3 with venv and uv 0.14.0 (including uvx). Keep the build independent of private documentation, local credentials and generated analyzer state.

```sh
make setup
make verify
```

Use the current stable Python release. Run setup on a fresh checkout and after dependency changes. It installs the npm lockfile, Playwright Chromium headless shell and the exact Python requirements. On minimal Linux systems, install the Chromium libraries with `node_modules/.bin/playwright install-deps chromium` after setup. A new `.venv` contains no bundled pip or setuptools. The tools require registry access.

[GitHub Actions](.github/workflows/verify.yml) runs setup and verification on pull requests to main, pushes to main, manual dispatch and every Monday at 05:37 UTC.

## Static analysis

`make verify` includes `make analyze`. It runs SonarLint in standalone mode through
`sonar-local-cli` and runs Opengrep through the Codacy Analysis CLI. The first run
downloads a JRE, the language server and analyzer plugins. Sonar checks Python,
JavaScript, TypeScript, Vue, CSS, HTML and XML. Go and SQL have separate checks.
Sonar warnings and errors, Opengrep findings and missing or failed scans block verification.
The Codacy CLI also uses Lizard for optional complexity profiling during rule selection.

Pull requests from this repository run SonarQube Cloud. Pushes to `main` also require [SonarQube Cloud](https://sonarcloud.io/)
and [Codacy](https://app.codacy.com/gh/AshyWIngs/orimset/dashboard) results for the pushed commit.
Configure `SONAR_PROJECT_KEY` as a repository variable and rotate the repository secret
`SONAR_TOKEN` before expiry. Only the pinned scanner step receives it. Fork PRs skip that job.
The scanner imports Go profiles, Python XML and JavaScript/TypeScript LCOV reports from the verification job
for the same commit. GitHub retains this coverage artifact for one day.
Codacy analyzes the public repository through its GitHub integration.

## Dependencies and releases

- `make audit` runs npm audit including development dependencies and pip-audit against the installed Python environment. High or Critical npm findings, any reported Python vulnerability and scanner failures block `make verify`.
- `make verify` also runs govulncheck with tests for each Go module. The temporary module in the policy tests exercises the scanner even before application sources exist.
- `make updates` reports the stable Python release, outdated Python packages, pinned Go tools, direct npm dependencies and action releases. It requires curl, jq and an authenticated GitHub CLI. A major action reference such as `v7` can already point to the latest patch. Check the resolved version before changing a pin.
- Scheduled and manual runs include the release report in the job log. Available updates are informational. A failed registry query fails the report. No dependencies are changed.

## Quality gate

- Check workflows with actionlint and validate [.golangci.yml](.golangci.yml). For every Go module, run gofmt, vet, golangci-lint and tests with the race detector. A Go source outside a module fails verification.
- Run [ESLint](eslint.config.mjs) with zero warnings on JS, TypeScript and Vue, including essential template rules. Validate standalone HTML with [HTML-Validate](.htmlvalidate.json) and CSS with [Stylelint](.stylelintrc.json), including each inline CSS block in Vue.
- Check Python types with [Pyright](pyrightconfig.json) in standard mode. Errors and warnings fail verification. Check Python formatting and lint with [Ruff](ruff.toml). Check PostgreSQL with [SQLFluff](.sqlfluff) with ignore files and inline noqa disabled.
- Enforce [source limits](#source-limits). Limit nesting to four blocks in Python and web scripts. In Go, nestif reports nested conditional complexity from 5. See [web rules](eslint.rules.mjs) for function limits.
- [jscpd](.jscpd.json) allows zero duplication for matches of at least 10 lines and 80 tokens.
- Go packages under a `public` path segment cannot depend on `admin` or `studio` packages in their own module, including transitively. In `public/` and `portal/` trees ESLint rejects direct private imports, re-exports and literal require or import calls. Check resolved aliases, shared code and public bundles when adding consumers.
- Run [policy tests](checks/) and require at least 80% line coverage of new or changed executable code. In `checks/`, diff-cover evaluates Python and Node.js reports separately, excluding tests. It compares against the PR base, the previous push tip or locally `origin/main`. Use `make verify BASE_REF=<commit>` for another base. A diff without measurable lines gives no coverage evidence.

Go and TypeScript have separate 80% diff gates. The Go profile comes from the race-enabled API and migration binary. TypeScript coverage measures the handwritten reader. A separate portal gate maps
server execution to Vue and TypeScript sources. With the disposable API running,
`make verify` builds Nuxt, checks raw HTML and Chromium navigation, and reads a
new publication with the same build. Verify the generated client through the consumer. The local checks do not establish cloud Quality Gate status.

## Source limits

| Source | Maximum columns | Maximum lines per file |
| --- | ---: | ---: |
| Go, JS, TypeScript, JSX, TSX | 100 | 700 |
| Python | 88 | 700 |
| Vue, HTML, CSS | 100 | 400 |
| PostgreSQL migrations and other SQL files | 80 | 400 |

[Prettier](.prettierrc.json) targets 80 columns for web files. [The size check](checks/verify.py) enforces the limits even for literals and comments. It counts Unicode code points with four-column tab stops, including indentation. Blank lines count toward file size. Tests use the same limits.

Use one attribute per line on multi-attribute elements. Keep CSS declarations on separate lines and split migrations by domain while preserving transactional units. Extract long templates and structured data into readable components or resources. Keep generated bundles out of source directories.

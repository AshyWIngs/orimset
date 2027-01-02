# Orimset

Orimset provides a read-only Content API for published translations, a separate
Studio workspace and API for staff sessions and publishing, generated TypeScript clients,
a Nuxt article reader and
a [UI style library](ui/README.md).

## Local Content API

Install the [verification tools](#verification), curl, OpenSSL and the latest
stable PostgreSQL **19.x** server and client. Use a non-root shell.

- On macOS, install `brew install postgresql@19`. The harness selects
  `$(brew --prefix postgresql@19)/bin`. The libpq package alone lacks the server.
- On Ubuntu, install `postgresql-19` and `postgresql-client-19` from
  [PGDG](https://www.postgresql.org/download/linux/ubuntu/).
  The default directory on Linux is `/usr/lib/postgresql/19/bin`.

No system service or PATH change is needed. For a custom installation, set
`ORIMSET_PG_BIN` to the absolute directory containing the actual `postgres`,
`initdb`, `pg_ctl`, `psql` and `pg_dump` executables from one build.
`make preview`, `make studio-preview` and `make content` check the tools before
initialization and report the running server version before migrations.
Use a separate cluster upgrade procedure for persistent data. The schema
upgrade below runs within PostgreSQL 19.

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
`content_owner`. A separate fixture role loads synthetic data. The public role
`content_reader` can read only the public view. This harness is for local testing.

## Local Studio access

Run `make studio-preview` after setup, with OpenSSL 3 or 4 on PATH. The harness
builds the pinned Caddy modules and creates a two-day TLS certificate. It prints
two HTTPS origins with a shared ephemeral port, a certificate path and a private
fixture directory. Stop it with Ctrl+C to discard the database and credentials.
No system trust or DNS changes are required for the commands below.

| Address | Routes |
| --- | --- |
| `public.localhost` | Published content under `/api/v1/content/` |
| `studio.localhost` | Workspace at `/`, staff API under `/api/v1/studio/` |

Each host serves its own Huma contract at `/openapi.json` and Swagger UI at
`/docs`. Caddy listens on IPv4 loopback and forwards Studio requests to a
private Unix socket. The direct Content API URL still works for `make sdk`.
`make preview` runs without Caddy or Studio credentials.

### Studio workspace

The preview generates both clients and builds the client-only Nuxt profile.
Caddy serves the application at the Studio origin and forwards API requests
to Go on a separate socket. Lists use `/records/<collection>`. Create with
`/new` or reopen an existing record with `/edit/<pathId-or-id>` under the list.
The browser keeps edits in memory. Saving a draft writes all edited languages
together. Readiness and publication apply to the selected translation only.

This branch still requires the login and workspace message endpoints.
Until the generated client includes them, the unmodified preview shows the
unavailable state. Only `make studio-ui` supplies test messages for these two
reads. It uses real sessions, permissions, editorial commands and public reads.
The test creates a separate disposable database and launches isolated Chromium
contexts. The test certificate is accepted only in those local contexts.

### Studio SDK

Set `EDGE_PORT` to the printed HTTPS port and `EDGE_CERT` to the certificate path.

```sh
export STUDIO_URL="https://studio.localhost:$EDGE_PORT"
make studio-sdk EDGE_PORT="$EDGE_PORT" EDGE_CERT="$EDGE_CERT"
```

Use the [Studio client example](sdk/studio/consumer/session.test.ts) with
the generated `sdk/studio/dist` package. The disposable logins `editor` and
`publisher` have random passwords in same-named private files. Keep passwords,
cookie values and CSRF tokens out of logs, command arguments and screenshots.

1. GET `/api/v1/studio/csrf` returns a cookie and a single-use `csrfToken`
   (200). Request a new pair before each login attempt. A challenge lasts up
   to ten minutes, with at most 4096 pending per process. Restart clears them.
2. POST `/api/v1/studio/session` with JSON `login` and `password`, the challenge
   cookie, exact Studio HTTPS Origin and `X-CSRF-Token`. Success (200) replaces
   the presented session and sets a Secure, HttpOnly, SameSite=Strict host cookie.
3. GET the session with that cookie. Both 200 responses contain `login`,
   `expiresAt`, a session `csrfToken` and current `permissions`. Each permission
   pairs a collection with an action. For `articles` the editor has `edit` and
   the publisher has `edit` and `publish`. Go rechecks assignments on each read.
   Use the API or Swagger UI for sign-in.
4. DELETE the session with its cookie, Origin and session token in
   `X-CSRF-Token`. Success (204) revokes the session and clears the cookie.
   Sessions expire after eight hours without renewal.

Browsers send `Origin` automatically on same-origin POST, PATCH and DELETE requests.
In Node.js, set `Origin` explicitly to the Studio HTTPS origin, including any
non-default port and no trailing slash. A missing or mismatched origin returns
403 (`forbidden`).

Correct malformed input on 400 (`invalid_request`). On 401 retry sign-in
(`invalid_credentials`) or start a new session (`unauthenticated`). On 403
(`forbidden`) check the Origin and CSRF pair. Retry after storage recovery
on 503 (`storage_unavailable`).

### Editing a collection

Use the session cookie for every request. For POST and PATCH, send JSON,
the exact Origin and the **session** token in `X-CSRF-Token`. The sign-in
challenge cannot authorize a write. Each route below is relative to
`/api/v1/studio/collections/{collection}`. The first six require `edit`.
The last requires `publish` on the same collection.

| Request | Result |
| --- | --- |
| GET `model?labelLocale=ru` | Current model version, material languages and ordered field definitions with localized labels |
| GET `records` | Record IDs, revisions, translation states and total. Optional `locale` and `state` must match one translation. Default limit 20, maximum 100, offset 0. |
| GET `records/{id}` | Editing model, values by language and current release metadata under `live`. Supports `labelLocale`. |
| POST `records` | Create drafts together. The server assigns the author, ID and initial revision (201). |
| PATCH `records/{id}` | Save one or more translations atomically and return the new revision and states (200). |
| POST `records/{id}/translations/{locale}/ready` | Validate one translation and its address, then mark that snapshot ready (200). |
| POST `records/{id}/translations/{locale}/publish` | Confirm the prepared slug and switch that language to its next release (200). |

Use the returned `pathId` in place of `{id}` when present. It safely addresses
imported IDs containing characters such as slashes. The original `id` remains
the identity shared with the public reader.

Check each translation's `editable` flag before displaying a form. A compatible
translation has a `fields` object, possibly empty. An incompatible translation
has `editable: false` and `fields: null`. Keep its metadata visible and omit
it when saving other languages. Its `modelVersion` identifies the source
draft or release, or is null for an unversioned draft. The current editing
version is `model.modelVersion`. Writing an incompatible translation returns
409 (`model_conflict`) and rolls back the entire command.

For example, create a record in `articles` using the current model version.

```json
{
  "modelVersion": 1,
  "translations": [
    {
      "locale": "pl",
      "slug": "sad-o-swicie",
      "fields": { "title": "Sad o świcie", "body": "Na trawie leży rosa." }
    },
    { "locale": "en", "fields": { "title": "Orchard at dawn" } }
  ]
}
```

Reopen the returned ID. For PATCH add `expectedRevision` to the same request
shape. Omitted languages, `fields` and individual keys retain their values.
Use `{"fields":{"summary":null}}` to clear a value or `{"slug":null}` to
clear a draft address. A translation with `"fields":null` rejects the entire
request with 400 (`invalid_request`). At preparation, the collection key,
language and slug together must fit in 2,048 UTF-8 bytes for the unique
address index. Each save, preparation and publication
increments the shared record revision. To prepare Polish, send
`{"modelVersion":1,"expectedRevision":2}` after the first save. Read back
the record as publisher, verify the language and address, then send
`{"modelVersion":1,"expectedRevision":3,"slug":"sad-o-swicie"}` to publish.
Use the actual revisions from your responses.

The English draft stays private. Editing Polish leaves the current release
visible until the next preparation and publication. Editing English alone
preserves Polish readiness. Changing the approved values, address, model
or labels invalidates readiness in the record, command results and list
filters. Prepare the translation again before publishing. Release numbers
include retired releases. For example, a live release 7 with a retired
release 8 advances to 9.

- On 404 (`not_found`), check the collection, record and language.
- On 409 keep local edits and reload. Reconcile `revision_conflict` with
  the latest record, and `model_conflict` with the current field definitions.
  For `not_ready`, review the draft and confirmed address before preparing
  again. For `slug_conflict`, choose a free address and prepare it again.
- On 422 (`invalid_field`), use `locale` and `key` to locate the problem.
  The response omits the submitted value. A failed command saves no changes.

The [Studio consumer](sdk/studio/consumer/editorial.test.ts) exercises both
clients. Run `EDITORIAL_SSR=1 make content` for an additional pass with a
single Nuxt process across publication, editing, rollback and republication.

### Schema upgrades

Before upgrading a version 1 database, provision the separate `studio_api`
login with CONNECT only, without role memberships or elevated privileges.

An isolated copy of an older preview may still grant `fixture` access to
content. Migration rejects these grants before changing the schema. On the
copy, verify the grants against the original preview. As the grantor, revoke
only the temporary privileges below. Then retry the migration as `content_owner`.

```sql
REVOKE SELECT, INSERT, UPDATE, DELETE
    ON ALL TABLES IN SCHEMA content FROM fixture;
REVOKE USAGE ON SCHEMA content FROM fixture;
```

Migration 2 grants read access to accounts and assignments and read, insert
and delete access to sessions. Only session digests are stored. The upgrade
check compares the published rows before and after migration.

Migration 3 preserves drafts, historical releases, staff sessions and assignments.
It enables only material languages found in each collection's translations,
including unpublished drafts. A collection without translations has an empty
language list until configured. The Studio preview explicitly seeds Polish
and English for articles. Label languages do not enable material languages.
The migration imports localized labels where available and uses field keys for
missing labels. Imported records have no inferred author. Partial legacy drafts
overlay compatible live values. A conflicting model requires reconciliation
before editing. The runtime can append editorial audit entries but cannot
change or delete them. The record, release switch and audit commit together.
The public reader still has access only to the publications view.

`make content` runs the database, HTTP and TypeScript integration checks in
a fresh cluster, including interruption and recovery. It compares two generated
clients, validates responses against the live schema and records coverage.

## Article reader

Keep `make preview` running and set `API_URL` to its printed Content API origin.
Generate the public SDK before building the reader. From the checkout root:

```sh
make sdk API_URL="$API_URL"
make portal
NODE_ENV=production NUXT_API_URL="$API_URL" NITRO_HOST=127.0.0.1 NITRO_PORT=3303 \
  node web/.output/server/index.mjs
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
for the same commit. The job also restores the generated SDK sources and declarations
and prepares Nuxt's TypeScript projects for type resolution. Generated files stay
outside the analysis scope. GitHub retains the artifact for one day.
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

Studio has its own 80% diff gate. Browser coverage is mapped to TypeScript and
Vue sources in `coverage/studio/lcov.info`. Missing files fail verification.
The Studio profile uses `web/studio/.nuxt`, `web/studio/.output` and `/_studio/`.
The portal retains its own SSR build and assets.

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

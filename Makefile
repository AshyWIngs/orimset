.PHONY: analyze setup audit verify updates
export CODACY_GLOBAL_DIR := $(CURDIR)/node_modules/.cache/codacy

ACTIONLINT_VERSION := v1.7.12
GOLANGCI_VERSION := v2.16.0
VULN_VERSION := v1.11.0
GO_TOOLS := github.com/rhysd/actionlint@$(ACTIONLINT_VERSION) \
	github.com/golangci/golangci-lint/v2@$(GOLANGCI_VERSION) \
	golang.org/x/vuln@$(VULN_VERSION)
export GOLANGCI := github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_VERSION)
export GOVULNCHECK := golang.org/x/vuln/cmd/govulncheck@$(VULN_VERSION)
export COVERAGE_FILE := coverage/.coverage
BASE_REF ?= origin/main
DIFF_OPTS = --compare-branch "$(BASE_REF)" --include-untracked --fail-under=80

setup:
	npm ci --ignore-scripts --include=dev --no-fund --no-audit
	PLAYWRIGHT_SKIP_BROWSER_GC=1 node_modules/.bin/playwright install chromium --only-shell
	uv venv --python 3.15.3 --allow-existing .venv
	uv pip install --python .venv/bin/python --only-binary :all: --no-deps -r requirements.txt
	uv pip check --python .venv/bin/python
	node_modules/.bin/codacy-analysis install --tool Semgrep

analyze:
	bash checks/analysis.sh

audit:
	npm audit --include=dev --audit-level=high
	site=$$(.venv/bin/python -c 'import sysconfig; print(sysconfig.get_path("purelib"))') && \
		uvx --python .venv/bin/python pip-audit@2.10.1 --strict --path "$$site"

updates:
	@.venv/bin/python --version
	@curl -fsSL --max-time 30 \
		'https://www.python.org/api/v2/downloads/release/?is_published=true&pre_release=false&is_latest=true' | \
		jq -er '.[] | select(.version == 3 and .is_latest) | "Latest stable: " + .name'
	uv pip list --python .venv/bin/python --outdated --strict
	@set -e; for tool in $(GO_TOOLS); do \
		latest=$$(go list -m -f '{{.Version}}' "$${tool%@*}@latest"); \
		echo "$$tool (latest $$latest)"; \
	done
	.venv/bin/python -B checks/updates.py

verify: audit analyze
	go run github.com/rhysd/actionlint/cmd/actionlint@$(ACTIONLINT_VERSION) .github/workflows/*.yml
	go run $(GOLANGCI) config verify --config .golangci.yml
	node_modules/.bin/pyright --pythonpath .venv/bin/python --warnings
	.venv/bin/ruff check .
	.venv/bin/ruff format --check .
	node_modules/.bin/eslint . --max-warnings=0
	node_modules/.bin/jscpd --config .jscpd.json .
	mkdir -p coverage
	node --test --experimental-test-coverage --test-coverage-include='checks/*.mjs' \
		--test-coverage-include='web/nuxt.config.ts' \
		--test-coverage-exclude='checks/*.test.mjs' --test-coverage-include-all \
		--test-reporter=spec --test-reporter-destination=stdout \
		--test-reporter=lcov --test-reporter-destination=coverage/web.info checks/*.test.mjs \
		checks/studio-ui/config.test.mjs
	.venv/bin/coverage run --source=checks --omit='*/test_*.py' -m unittest discover -v -s checks
	.venv/bin/coverage xml -o coverage/checks.xml
	.venv/bin/diff-cover coverage/checks.xml $(DIFF_OPTS)
	.venv/bin/diff-cover coverage/web.info $(DIFF_OPTS)
	.venv/bin/python -B checks/verify.py
	bash checks/test_postgres.sh
	$(MAKE) content PORTAL_TEST=1
	$(MAKE) studio-ui
	.venv/bin/diff-cover coverage/studio/lcov.info $(DIFF_OPTS)
	.venv/bin/diff-cover coverage/portal/lcov.info $(DIFF_OPTS)
	.venv/bin/diff-cover coverage/go.info $(DIFF_OPTS)
	.venv/bin/diff-cover coverage/reader.info $(DIFF_OPTS)

.PHONY: preview content sdk
preview:
	bash checks/content.sh preview

content:
	bash checks/content.sh verify

sdk:
	mkdir -p coverage
	curl --noproxy 127.0.0.1 -fsS "$(API_URL)/openapi.json" -o coverage/openapi.json
	node_modules/.bin/openapi-ts --no-log-file -i ./coverage/openapi.json -o sdk/public/generated
	node_modules/.bin/tsc -p sdk/public

.PHONY: portal portal-test
portal portal-test: export NUXT_TELEMETRY_DISABLED := 1
portal:
	node_modules/.bin/nuxt typecheck web
	node_modules/.bin/nuxt build web

portal-test: export PORTAL_COVERAGE := 1
portal-test: portal
	node_modules/.bin/mcr --reports lcovonly --entryFilter '**/web/.output/server/chunks/**' \
		--outputFilter 'web/portal/**' --outputDir coverage/portal \
		node --test checks/portal/article.test.mjs
	grep -q '^SF:web/portal/server/read.ts' coverage/portal/lcov.info
	grep -q '^SF:web/portal/pages/.*.vue' coverage/portal/lcov.info

.PHONY: studio-preview studio-sdk
studio-preview:
	bash checks/content.sh studio

studio-sdk:
	mkdir -p coverage
	curl --noproxy studio.localhost --cacert "$(EDGE_CERT)" \
		--resolve "studio.localhost:$(EDGE_PORT):127.0.0.1" \
		-fsS "$(STUDIO_URL)/openapi.json" -o coverage/studio-openapi.json
	node_modules/.bin/openapi-ts --no-log-file -i ./coverage/studio-openapi.json -o sdk/studio/generated
	node_modules/.bin/tsc -p sdk/studio

.PHONY: studio studio-check studio-ui
studio studio-check: export STUDIO_BUILD := 1
studio studio-check: export NUXT_TELEMETRY_DISABLED := 1
studio-check:
	node_modules/.bin/nuxt prepare web
	node_modules/.bin/vue-tsc --noEmit -p web/studio/.nuxt/tsconfig.app.json

studio: studio-check
	node_modules/.bin/nuxt build web

studio-ui:
	bash checks/content.sh ui

.PHONY: setup verify

export GOLANGCI := github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.15.0
export COVERAGE_FILE := coverage/.coverage
BASE_REF ?= origin/main
DIFF_OPTS = --compare-branch "$(BASE_REF)" --include-untracked --fail-under=80

setup:
	npm ci --ignore-scripts --no-fund
	python3 -m venv .venv
	.venv/bin/python -m pip install -r requirements.txt
	.venv/bin/python -m pip check

verify:
	go run github.com/rhysd/actionlint/cmd/actionlint@v1.7.12 .github/workflows/*.yml
	go run $(GOLANGCI) config verify --config .golangci.yml
	.venv/bin/ruff check .
	.venv/bin/ruff format --check .
	node_modules/.bin/eslint . --max-warnings=0
	node_modules/.bin/jscpd --config .jscpd.json .
	mkdir -p coverage
	node --test --experimental-test-coverage --test-coverage-include='checks/*.mjs' \
		--test-coverage-exclude='checks/*.test.mjs' --test-coverage-include-all \
		--test-reporter=spec --test-reporter-destination=stdout \
		--test-reporter=lcov --test-reporter-destination=coverage/web.info checks/*.test.mjs
	.venv/bin/coverage run --source=checks --omit='*/test_*.py' -m unittest discover -s checks
	.venv/bin/coverage xml -o coverage/checks.xml
	.venv/bin/diff-cover coverage/checks.xml $(DIFF_OPTS)
	.venv/bin/diff-cover coverage/web.info $(DIFF_OPTS)
	.venv/bin/python -B checks/verify.py

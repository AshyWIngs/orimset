.PHONY: verify

# Keep the same entry point in a standalone checkout and in GitHub Actions.
verify:
	go run github.com/rhysd/actionlint/cmd/actionlint@v1.7.12 .github/workflows/*.yml
	go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.15.0 config verify --config .golangci.yml
	node --check eslint.rules.mjs
	python3 -m json.tool .jscpd.json >/dev/null
	python3 -c 'import tomllib, sys; tomllib.load(sys.stdin.buffer)' < ruff.toml
	python3 -c 'import configparser, sys; configparser.ConfigParser().read_file(sys.stdin)' < .sqlfluff

#!/usr/bin/env bash
set -euo pipefail
scratch=$(mktemp -d "${TMPDIR:-/tmp}/orimset-analysis.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

# The local Sonar language server can return a partial result with exit code 0.
git ls-files -z --cached --others --exclude-standard > "$scratch/files"
sources=()
while IFS= read -r -d '' file; do
    [[ -f "$file" && ! -L "$file" ]] || continue
    case "$file" in
        *.py|*.js|*.mjs|*.cjs|*.jsx|*.ts|*.tsx|*.vue|*.html|*.css|*.xml)
            [[ "$file" != *,* ]] || { echo "Unsupported comma in path: $file" >&2; exit 1; }
            sources+=("./$file") ;;
        *) continue ;;
    esac
done < "$scratch/files"
count=${#sources[@]}
(( count > 0 )) || { echo 'No sources for analysis' >&2; exit 1; }
node_modules/.bin/sonar-local --standalone --fail-on warning --sources "$(IFS=,; echo "${sources[*]}")" |
    tee "$scratch/sonar"
awk -v total="$count/$count" '/^[0-9]+ issue[(]s[)]/ {
    seen++; complete = ($0 == $1 " issue(s) in " total " file(s).")
} END {exit !(seen == 1 && complete)}' "$scratch/sonar" ||
    { echo 'Incomplete Sonar analysis' >&2; exit 1; }

# Codacy uses the Semgrep tool ID for Opengrep. An empty tool list is not a scan.
cli=node_modules/.bin/codacy-analysis
PATH="$PWD/.venv/bin:$PATH" "$cli" init --auto --dry-run --no-update-notifier > "$scratch/config.json"
jq -se 'length == 1 and any(.[0].tools[];
    .toolId == "Semgrep" and (.patterns | type == "array" and length > 0 and
        all(.patternId | type == "string" and length > 0)))' \
    "$scratch/config.json" >/dev/null || { echo 'Missing Codacy rules' >&2; exit 1; }
# Preserve the scanner failure even if it could only write part of the report.
status=0
"$cli" analyze --config-file "$scratch/config.json" --tool Semgrep --fail-if-missing \
    --no-update-notifier --output-format json > "$scratch/report.json" || status=$?
jq -c '.errors[], .issues[] | {toolId, filePath, line, patternId, message}' "$scratch/report.json" ||
    (( status != 0 ))
if (( status != 0 )); then exit "$status"; fi
jq -se 'length == 1 and (.[0] | .errors == [] and .issues == [] and
    (.toolResults | type == "array" and length == 1) and
    (.toolResults[0] | .toolId == "Semgrep" and .status == "success" and
        (.filesAnalyzed | type == "number" and . > 0 and floor == .) and
        .errorCount == 0 and .issueCount == 0))' "$scratch/report.json" >/dev/null ||
    { echo 'Codacy found issues or returned an incomplete report' >&2; exit 1; }

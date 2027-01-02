#!/usr/bin/env bash
set -euo pipefail

pg_bin=${ORIMSET_PG_BIN:-}
if [[ -z $pg_bin ]]; then
    if [[ $OSTYPE == darwin* ]]; then
        prefix=$(brew --prefix postgresql@19) || {
            echo 'Install the PostgreSQL 19 server with Homebrew (postgresql@19)' >&2
            exit 1
        }
        pg_bin="$prefix/bin"
    else
        pg_bin=/usr/lib/postgresql/19/bin
    fi
fi

# Check each executable before creating any data. Never fill gaps from PATH.
pg_release=
for tool in postgres initdb pg_ctl psql pg_dump; do
    binary="$pg_bin/$tool"
    if [[ $binary != /* || ! -f $binary || ! -x $binary || -L $binary ]]; then
        echo "Expected a PostgreSQL 19 executable in one absolute bin directory: $binary" >&2
        exit 1
    fi
    label="$tool (PostgreSQL) "
    if ! version=$(LC_ALL=C "$binary" --version) || [[ $version != "$label"* ]]; then
        echo "Cannot identify PostgreSQL 19 tool $binary: $version" >&2
        exit 1
    fi
    release=${version#"$label"}
    if [[ ! $release =~ ^19\.[0-9]+([[:space:]]|$) ||
          $release != "${pg_release:-$release}" ]]; then
        echo "Expected PostgreSQL ${pg_release:-19.x} for $binary, found $release" >&2
        exit 1
    fi
    pg_release=$release
done
echo "PostgreSQL tools: $pg_release in $pg_bin"

# PostgreSQL Unix socket paths have a short platform limit.
scratch=$(mktemp -d /tmp/orimset-pg.XXXXXXXX)
server=
edge_pid=
ui_pid=
portal_pid=
browser_pid=
recovery="$scratch/recovery"
mode=${1:-verify}
source checks/studio.sh

# Both session leaders are direct children. Check their groups as well because
# a crashed supervisor can leave Nuxt behind, and Chromium has renderer workers.
portal_running() {
    local pid
    for pid in "$portal_pid" "$browser_pid"; do
        [[ -n $pid ]] || continue
        if kill -0 "$pid" 2>/dev/null || kill -0 -- "-$pid" 2>/dev/null; then
            return 0
        fi
    done
    return 1
}

wait_for_portal_exit() {
    local deadline=$((SECONDS + $1))
    while portal_running; do
        if (( SECONDS >= deadline )); then return 1; fi
        sleep 0.1
    done
}

wait_for_exit() {
    local pid=$1 deadline=$((SECONDS + $2))
    while kill -0 "$pid" 2>/dev/null; do
        if (( SECONDS >= deadline )); then
            echo "Timed out waiting for PID $pid" >&2
            return 1
        fi
        sleep 0.1
    done
}

stop_portal() {
    local pid
    if [[ -n $portal_pid ]]; then
        kill -TERM "$portal_pid" 2>/dev/null || true
        # Let the coordinator request a graceful browser shutdown first.
        wait_for_exit "$portal_pid" 10 || true
    fi
    for pid in "$portal_pid" "$browser_pid"; do
        [[ -n $pid ]] || continue
        kill -TERM -- "-$pid" 2>/dev/null || true
    done
    if ! wait_for_portal_exit 2; then
        for pid in "$portal_pid" "$browser_pid"; do
            [[ -n $pid ]] || continue
            # Also cover interruption between fork and setsid.
            kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
        done
        if ! wait_for_portal_exit 5; then
            echo "Portal processes did not stop. Retaining $scratch" >&2
            return 1
        fi
    fi
    for pid in "$portal_pid" "$browser_pid"; do
        if [[ -n $pid ]]; then wait "$pid" 2>/dev/null || true; fi
    done
}

cleanup() {
    local status=$? stopped=1 pid
    trap '' INT TERM
    if [[ -n $portal_pid || -n $browser_pid ]]; then
        stop_portal || stopped=0
    fi
    for pid in "$ui_pid" "$edge_pid" "$server"; do
        [[ -n $pid ]] || continue
        kill -TERM "$pid" 2>/dev/null || true
        if ! wait_for_exit "$pid" 5; then
            kill -KILL "$pid" 2>/dev/null || true
            if ! wait_for_exit "$pid" 5; then
                stopped=0
                continue
            fi
        fi
        wait "$pid" || true
    done
    if [[ -f $scratch/data/postmaster.pid ]]; then
        "$pg_bin/pg_ctl" -D "$scratch/data" -m fast -w stop || {
            if (( status == 0 )); then status=1; fi
            exit "$status"
        }
    fi
    if (( stopped )); then
        rm -rf -- "$scratch" || stopped=0
    fi
    if (( status == 0 && ! stopped )); then status=1; fi
    if [[ -n $portal_pid || -n $browser_pid ]]; then
        echo "Portal cleanup status=$status"
    fi
    exit "$status"
}
# A signal can arrive after fork but before Bash stores $!. Defer the exit
# until cleanup knows which child to reap.
interrupted=0
resume_interrupts() {
    trap 'exit 130' INT TERM
    if (( interrupted )); then exit 130; fi
}
trap cleanup EXIT
resume_interrupts

# Never inherit a target, credentials or service configuration from the caller.
for key in ${!PG@}; do unset "$key"; done
unset STUDIO_SOCKET STUDIO_AUTHORITY TEST_STUDIO_UPGRADE
export PGHOST="$scratch" PGUSER=postgres PGDATABASE=postgres
export PGDATA="$scratch/data" PGCLIENTENCODING=UTF8
"$pg_bin/initdb" -U postgres --encoding=UTF8 --locale=C --auth-local=trust --auth-host=reject >/dev/null
printf "listen_addresses = ''\nunix_socket_directories = '%s'\n" "$scratch" >> "$PGDATA/postgresql.conf"
sql() { "$pg_bin/psql" -XqAt -v ON_ERROR_STOP=1 "$@"; }
start_db() {
    local version number
    "$pg_bin/pg_ctl" -l "$scratch/postgres.log" -w start
    version=$(sql -c 'SHOW server_version')
    number=$(sql -c 'SHOW server_version_num')
    echo "PostgreSQL server_version=$version server_version_num=$number"
    if [[ ! $number =~ ^[1-9][0-9]{5}$ || $version != "$pg_release" ]] ||
        (( number < 190000 || number >= 200000 )); then
        echo "Expected PostgreSQL $pg_release (19.x), found $version ($number)" >&2
        exit 1
    fi
}
start_db
sql <<'SQL'
CREATE ROLE content_owner LOGIN;
CREATE ROLE content_reader LOGIN;
CREATE ROLE fixture LOGIN;
CREATE ROLE studio_api LOGIN;
CREATE DATABASE upgrade OWNER content_owner;
REVOKE ALL ON DATABASE upgrade FROM public;
GRANT CONNECT ON DATABASE upgrade TO content_reader, studio_api;
CREATE DATABASE publications OWNER content_owner;
CREATE DATABASE incompatible OWNER content_owner;
REVOKE ALL ON DATABASE publications FROM public;
REVOKE ALL ON DATABASE incompatible FROM public;
GRANT CONNECT ON DATABASE publications TO content_reader, fixture, studio_api;
SQL
export PGDATABASE=publications
mkdir -p "$scratch/cov"
export GORACE=atexit_sleep_ms=0 GOCOVERDIR="$scratch/cov"
(cd api && go build -race -cover -o "$scratch/api" .)
if [[ $mode != preview ]]; then
    (cd checks/caddy && go build -covermode=atomic -cover -o "$scratch/caddy" .)
fi
if [[ $mode == verify ]]; then
    sql -c 'GRANT CONNECT ON DATABASE upgrade TO fixture'
    (cd api && PGUSER=content_owner PGDATABASE=upgrade TEST_STUDIO_UPGRADE=1 \
        go test -race -cover -count=1 ./... -args -test.gocoverdir="$scratch/cov")
    sql -c 'REVOKE CONNECT ON DATABASE upgrade FROM fixture'
    go run "$GOVULNCHECK" -mode=binary "$scratch/caddy"
fi
migrate() { PGUSER=content_owner "$scratch/api" migrate; }
migrate
snapshot() {
    "$pg_bin/pg_dump" -s | sed '/^\\/d'
    sql -c 'TABLE public.goose_db_version'
}
snapshot > "$scratch/before"
migrate
snapshot > "$scratch/after"
diff -u "$scratch/before" "$scratch/after"
sql -d incompatible -c 'CREATE SCHEMA content'
sql -c 'GRANT CONNECT ON DATABASE incompatible TO content_reader, studio_api'
reject_migration() {
    if migrate 2>"$scratch/migration"; then
        echo 'Accepted incompatible schema' >&2
        exit 1
    fi
    grep -q 'incompatible database or role privileges' "$scratch/migration"
}
PGDATABASE=incompatible reject_migration
drift() {
    local change=$1 restore=$2
    sql -c "$change"
    reject_migration
    sql -c "$restore"
}
drift 'GRANT UPDATE ON content.fields TO content_reader' \
    'REVOKE UPDATE ON content.fields FROM content_reader'
drift 'REVOKE CONNECT ON DATABASE publications FROM content_reader' \
    'GRANT CONNECT ON DATABASE publications TO content_reader'
drift 'GRANT USAGE ON SEQUENCE public.goose_db_version_id_seq TO content_reader' \
    'REVOKE USAGE ON SEQUENCE public.goose_db_version_id_seq FROM content_reader'
drift 'GRANT MAINTAIN ON content.translations TO content_reader' \
    'REVOKE MAINTAIN ON content.translations FROM content_reader'
drift 'UPDATE public.goose_db_version SET version_id=99 WHERE version_id=1' \
    'UPDATE public.goose_db_version SET version_id=1 WHERE version_id=99'
drift 'ALTER TABLE content.model_fields ADD COLUMN unexpected text' \
    'ALTER TABLE content.model_fields DROP COLUMN unexpected'
drift 'GRANT SELECT(password_digest) ON studio.accounts TO content_reader' \
    'REVOKE SELECT(password_digest) ON studio.accounts FROM content_reader'
drift 'GRANT USAGE ON SCHEMA studio TO fixture' 'REVOKE USAGE ON SCHEMA studio FROM fixture'
drift 'GRANT SELECT(password_digest) ON studio.accounts TO fixture' \
    'REVOKE SELECT(password_digest) ON studio.accounts FROM fixture'
drift 'GRANT SELECT ON studio.accounts TO fixture' 'REVOKE SELECT ON studio.accounts FROM fixture'
drift 'GRANT studio_api TO fixture' 'REVOKE studio_api FROM fixture'
drift "SET ROLE content_owner; CREATE TYPE studio.extra AS ENUM ('unknown')" \
    'DROP TYPE studio.extra'
drift "SET ROLE content_owner; CREATE FUNCTION studio.extra() RETURNS int LANGUAGE sql AS 'SELECT 1'" \
    'DROP FUNCTION studio.extra()'
drift 'CREATE POLICY extra ON studio.accounts USING (true)' 'DROP POLICY extra ON studio.accounts'
drift 'CREATE TRIGGER extra BEFORE UPDATE ON studio.accounts
    FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger()' \
    'DROP TRIGGER extra ON studio.accounts'
drift 'CREATE RULE extra AS ON DELETE TO studio.sessions DO INSTEAD NOTHING' \
    'DROP RULE extra ON studio.sessions'
drift 'GRANT UPDATE ON studio.sessions TO studio_api' \
    'REVOKE UPDATE ON studio.sessions FROM studio_api'
drift 'REVOKE DELETE ON studio.sessions FROM studio_api' \
    'GRANT DELETE ON studio.sessions TO studio_api'
drift 'ALTER TABLE studio.accounts ADD COLUMN unexpected text' \
    'ALTER TABLE studio.accounts DROP COLUMN unexpected'
index_sql=$(sql -c "SELECT pg_get_indexdef('content.one_live_address'::regclass)")
drift 'DROP INDEX content.one_live_address' "SET ROLE content_owner; $index_sql"
migrate
sql <<'SQL'
GRANT USAGE ON SCHEMA content, studio TO fixture;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA studio TO fixture;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA content TO fixture;
SQL
export PGUSER=fixture
sql -1 -f api/testdata/seed.sql
if [[ $mode != preview ]]; then prepare_studio; fi
finish_fixtures() {
    PGUSER=postgres sql <<'SQL'
REVOKE ALL ON ALL TABLES IN SCHEMA content, studio FROM fixture;
REVOKE ALL ON SCHEMA content, studio FROM fixture;
SQL
    migrate
}
if [[ $mode != verify ]]; then finish_fixtures; fi
trap 'interrupted=1' INT TERM
"$scratch/api" > "$scratch/address" &
server=$!
resume_interrupts
for _ in {1..100}; do
    if [[ -s $scratch/address ]]; then break; fi
    kill -0 "$server"
    sleep 0.1
done
export API_URL
API_URL=$(cat "$scratch/address")
[[ $API_URL =~ ^http://127\.0\.0\.1:[0-9]+$ ]]
# Keep requests to the private preview off user-configured proxies.
export NO_PROXY=127.0.0.1 no_proxy=127.0.0.1
curl -fsS "$API_URL/openapi.json" > "$scratch/schema.json"
echo "Swagger UI: $API_URL/docs"

if [[ $mode != preview ]]; then
    export STUDIO_UI=0
    if [[ $mode == studio || $mode == ui ]]; then export STUDIO_UI=1; fi
    # start_edge also waits for readiness. Once it has a PID, allow immediate exit.
    trap 'if [[ -n $edge_pid ]]; then exit 130; fi; interrupted=1' INT TERM
    start_edge
    resume_interrupts
    echo "Public: $PUBLIC_URL/docs"
    echo "Studio: $STUDIO_URL/docs"
fi
if [[ $mode == studio || $mode == ui ]]; then
    source checks/studio-ui/launch.sh
    start_workspace
    if [[ $mode == ui ]]; then
        check_workspace
        exit
    fi
    echo "Studio workspace: $STUDIO_URL/"
    echo "Certificate: $EDGE_CERT"
    echo "Private fixture directory: $scratch"
fi
if [[ $mode != verify ]]; then
    wait "$server"
    exit
fi

curl -fsS -D "$scratch/headers" "$API_URL/docs" > "$scratch/docs"
grep -Fq 'data-url="/openapi.json"' "$scratch/docs"
if grep -q 'https://' "$scratch/docs" "$scratch/headers"; then
    echo 'Expected local Swagger UI resources' >&2
    exit 1
fi
for asset in swagger-ui.css swagger-ui-bundle.js; do
    hash=$(curl -fsS "$API_URL/$asset" | openssl dgst -sha384 -binary | openssl base64 -A)
    grep -Fq "/$asset\" crossorigin integrity=\"sha384-$hash\"" "$scratch/docs"
done

source checks/storage.sh
make sdk
cmp "$scratch/schema.json" coverage/openapi.json
node_modules/.bin/openapi-ts --no-log-file -i ./coverage/openapi.json -o "$scratch/client"
diff -ru sdk/public/generated "$scratch/client"
if grep -Er 'internal_key|PRIVATE_LABEL|PRIVATE_VALUE|DRAFT_|admin\.|/studio/' \
    coverage/openapi.json sdk/public/generated; then
    echo 'Unexpected private content in public contract' >&2
    exit 1
fi
check_hosts
make studio-sdk
cmp "$scratch/studio.json" coverage/studio-openapi.json
node_modules/.bin/tsc -p sdk/studio/consumer
studio_consumer initial
check_revocation
node_modules/.bin/tsc -p sdk/consumer
consumer() { SCENARIO=$1 node --test sdk/consumer/consumer.test.ts; }
node --test --experimental-test-coverage --test-coverage-include='sdk/consumer/public/*.ts' \
    --test-reporter=spec --test-reporter-destination=stdout \
    --test-reporter=lcov --test-reporter-destination=coverage/reader.info sdk/consumer/consumer.test.ts

portal_checkpoint() {
    [[ -n $portal_pid ]] || return 0
    local phase=$1 deadline=$((SECONDS + 90))
    if [[ $phase != initial ]]; then
        [[ ! -e $recovery/$phase.ok ]] || {
            echo "Premature portal acknowledgement: $phase" >&2
            return 1
        }
        touch "$recovery/$phase"
    fi
    while [[ ! -f $recovery/$phase.ok ]]; do
        if ! kill -0 "$portal_pid" 2>/dev/null; then
            echo "Portal test exited before confirming $phase" >&2
            wait "$portal_pid"
            return 1
        fi
        if (( SECONDS >= deadline )); then
            echo "Timed out waiting for portal phase $phase" >&2
            return 1
        fi
        sleep 0.1
    done
}

finish_portal() {
    [[ -n $portal_pid ]] || return 0
    portal_checkpoint recovered
    # Reap the coordinator first. Its error must survive even if Chromium
    # still needs a forced shutdown after the final acknowledgement.
    wait_for_exit "$portal_pid" 10
    wait "$portal_pid"
    if ! wait_for_portal_exit 5; then
        echo 'Portal process groups did not stop' >&2
        return 1
    fi
    wait "$browser_pid"
    portal_pid=
    browser_pid=
}

start_portal() {
    local shell_path port deadline postmaster
    local profile="$scratch/browser/profile"
    local -a isolated=(env -i PATH="$PATH" HOME="$scratch/browser" TMPDIR="$scratch/browser")
    local -a leader=(python3 -c 'import os, sys; os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])')
    mkdir -p "$recovery" "$profile"
    shell_path=$(node --input-type=module -e "
        import { chromiumShell } from './checks/portal/recovery.test.mjs'
        console.log(chromiumShell())
    ")
    [[ $shell_path == /* && -x $shell_path ]]
    # Match Playwright's headless shell settings. Keep the debug endpoint local
    # and let Chromium allocate the port and publish it in the private profile.
    trap 'interrupted=1' INT TERM
    "${isolated[@]}" "${leader[@]}" "$shell_path" --user-data-dir="$profile" \
        --remote-debugging-address=127.0.0.1 --remote-debugging-port=0 \
        --disable-background-networking --disable-component-update --disable-sync \
        --no-first-run --no-default-browser-check --disable-dev-shm-usage --no-sandbox \
        > "$scratch/browser.log" 2>&1 &
    browser_pid=$!
    resume_interrupts
    deadline=$((SECONDS + 10))
    while ! read -r port 2>/dev/null < "$profile/DevToolsActivePort"; do
        if ! kill -0 "$browser_pid" 2>/dev/null; then
            echo 'Chromium exited before publishing its port' >&2
            wait "$browser_pid"
            return 1
        fi
        if (( SECONDS >= deadline )); then
            echo 'Timed out waiting for Chromium' >&2
            return 1
        fi
        sleep 0.1
    done
    [[ $port =~ ^[1-9][0-9]{0,4}$ ]] && (( port <= 65535 )) || return 1
    trap 'interrupted=1' INT TERM
    "${isolated[@]}" API_URL="$API_URL" PORTAL_CDP_URL="http://127.0.0.1:$port" \
        "${leader[@]}" node checks/portal/recovery.test.mjs "$recovery" &
    portal_pid=$!
    resume_interrupts
    read -r postmaster < "$PGDATA/postmaster.pid"
    echo "Portal recovery supervisor=$portal_pid browser=$browser_pid" \
        "scratch=$scratch bash=$$ postgres=$postmaster"
}

if [[ ${PORTAL_TEST:-} == 1 ]]; then
    make portal-test
    start_portal
    portal_checkpoint initial
fi
sql -1 -f api/testdata/publish.sql
consumer bilingual
sql -1 <<'SQL'
UPDATE content.models SET is_current = false WHERE collection_key = 'articles';
UPDATE content.models SET is_current = true WHERE model_version = 2;
UPDATE content.translations SET draft = '{"body":"DRAFT_NEW"}' WHERE translation_id = 'tr_201';
UPDATE content.releases SET is_live = false WHERE translation_id = 'tr_202';
SQL
consumer withdrawn
sql -c "UPDATE content.fields SET is_public=false WHERE field_key='summary'"
consumer hidden
sql -c "UPDATE content.collections SET is_public=false WHERE collection_key='articles'"
consumer closed
sql -1 <<'SQL'
UPDATE content.collections SET is_public = true WHERE collection_key = 'articles';
UPDATE content.releases SET is_live = false WHERE translation_id = 'tr_201';
UPDATE content.releases SET is_live = true WHERE publication_version = 8;
SQL
consumer switched
portal_checkpoint switched
sign_in editor
editor_token() {
    session -f | jq -er 'select(.login == "editor" and (.csrfToken | length > 0)) |
        "X-CSRF-Token: " + .csrfToken'
}
editor_token > "$scratch/token"
"$pg_bin/pg_ctl" -m fast -w stop
consumer outage
check_outage
portal_checkpoint outage
start_db
finish_fixtures
editor_token | cmp -s "$scratch/token" -
expect_messages login ru L -b "$scratch/cookies"
workspace SAE
echo 'Studio editor session retained after PostgreSQL restart'
echo 'Studio login and editor catalogs matched after restart'
consumer switched
finish_portal
kill -TERM "$edge_pid"
wait_for_exit "$edge_pid" 5
wait "$edge_pid"
edge_pid=
kill -TERM "$server"
wait_for_exit "$server" 5
wait "$server"
server=
go tool covdata textfmt -i="$scratch/cov" -o="$scratch/profile"
sed 's|^github.com/AshyWIngs/orimset/||' "$scratch/profile" > coverage/go.out
# diff-cover reads line coverage. Keep the original block profile for Sonar.
awk -F '[:., ]' '
NR == 1 { next }
$1 != file {
    if (file) print "end_of_record"
    file = $1
    print "SF:" file ".go"
}
{ for (line = $3; line <= $5; line++) print "DA:" line "," $8 }
END { print "end_of_record" }
' coverage/go.out > coverage/go.info
grep -q '^DA:[0-9][0-9]*,[1-9]' coverage/go.info
grep -q '^DA:[0-9][0-9]*,[1-9]' coverage/reader.info

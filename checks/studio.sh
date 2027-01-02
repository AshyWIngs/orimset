#!/usr/bin/env bash
# Sourced by the disposable cluster harness. Never export fixture credentials
# to build tools, the server, Caddy or its logs.
set -euo pipefail

source checks/editorial.sh
source checks/studio-i18n.sh

readonly -a status_only=(-o /dev/null -w '%{http_code}')

with_credentials() {
    STUDIO_EDITOR_PASSWORD=$(<"$scratch/editor") \
    STUDIO_PUBLISHER_PASSWORD=$(<"$scratch/publisher") "$@"
}

prepare_studio() {
    umask 077
    local login
    for login in editor publisher; do
        openssl rand -hex 24 > "$scratch/$login"
    done
    with_credentials "$scratch/api" seed-studio
    EDGE_PORT=$(node -e '
      const server = require("node:net").createServer()
      server.listen(0, "127.0.0.1", () => {
        console.log(server.address().port)
        server.close()
      })')
    export EDGE_PORT
    export STUDIO_SOCKET="$scratch/studio.sock" STUDIO_AUTHORITY="studio.localhost:$EDGE_PORT"
    export STUDIO_URL="https://$STUDIO_AUTHORITY" PUBLIC_URL="https://public.localhost:$EDGE_PORT"
    export EDGE_CERT="$scratch/edge.pem" EDGE_KEY="$scratch/edge.key"
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -noenc -days 2 \
        -subj /CN=studio.localhost -addext subjectAltName=DNS:studio.localhost,DNS:public.localhost \
        -keyout "$EDGE_KEY" -out "$EDGE_CERT"
}

edge_request() {
    curl --noproxy '*' --cacert "$EDGE_CERT" --max-time 8 -sS \
        --resolve "studio.localhost:$EDGE_PORT:127.0.0.1" \
        --resolve "public.localhost:$EDGE_PORT:127.0.0.1" "$@"
}

start_edge() {
    export CONTENT_ORIGIN="$API_URL"
    local -a proxy=(env XDG_CONFIG_HOME="$scratch/config" XDG_DATA_HOME="$scratch/data-edge"
        "$scratch/caddy")
    "${proxy[@]}" validate --config checks/Caddyfile
    # Access and error diagnostics may contain request headers.
    "${proxy[@]}" run --config checks/Caddyfile >/dev/null 2>&1 &
    edge_pid=$!
    for _ in {1..100}; do
        kill -0 "$edge_pid"
        if edge_request -f "$STUDIO_URL/openapi.json" -o "$scratch/studio.json" 2>/dev/null; then
            return
        fi
        sleep 0.1
    done
    echo 'Studio proxy did not become ready' >&2
    exit 1
}

check_hosts() {
    local host
    edge_request -f "$PUBLIC_URL/openapi.json" -o "$scratch/public.json"
    cmp "$scratch/schema.json" "$scratch/public.json"
    edge_request -f "$PUBLIC_URL/api/v1/content/articles/wiosna?locale=pl" \
        | jq -e '.locale == "pl" and .fields[0].value == "Wiosna"' >/dev/null
    for host in "$PUBLIC_URL" "$STUDIO_URL"; do
        edge_request -f "$host/docs" | grep 'data-url="/openapi.json"' >/dev/null
        for asset in swagger-ui.css swagger-ui-bundle.js; do
            edge_request -f "$host/$asset" | cmp - "node_modules/swagger-ui-dist/$asset"
        done
    done
    [[ $(edge_request "${status_only[@]}" "$PUBLIC_URL/api/v1/studio/csrf") == 404 ]]
    [[ $(edge_request "${status_only[@]}" "$PUBLIC_URL/api/v1/studio/session" \
        -H "X-Forwarded-Host: $STUDIO_AUTHORITY") == 404 ]]
    [[ $(edge_request "${status_only[@]}" \
        "$STUDIO_URL/api/v1/content/articles/wiosna?locale=pl") == 404 ]]
    [[ $(edge_request "${status_only[@]}" "$STUDIO_URL/docs" \
        -H "Host: public.localhost:$EDGE_PORT") == 421 ]]
    [[ $(edge_request "${status_only[@]}" "$STUDIO_URL/docs" \
        -H "Host: unknown.localhost:$EDGE_PORT") == 421 ]]
    [[ $(curl --noproxy '*' -sS "${status_only[@]}" -H "Host: $STUDIO_AUTHORITY" \
        "$API_URL/api/v1/studio/csrf") == 421 ]]
    [[ $(curl --noproxy '*' -sS "${status_only[@]}" \
        "$API_URL/api/v1/studio/csrf") == 404 ]]
    check_studio_contract
    if grep -Eri 'studio|csrf|admin\.|password|set-cookie' \
        "$scratch/public.json" sdk/public/generated > /dev/null; then
        echo 'Private surface in public contract' >&2
        exit 1
    fi
}

studio_consumer() {
    local scenario=$1
    SCENARIO="$scenario" NODE_EXTRA_CA_CERTS="$EDGE_CERT" \
        with_credentials node --test sdk/studio/consumer/session.test.ts
    if [[ $scenario == initial ]]; then
        # Record IDs predating Studio need not be URL segments.
        sql -1 <<'SQL'
INSERT INTO content.records (record_id,collection_key) VALUES
    ('archive/42','articles'), ('..','articles'), ('~Li4','articles'), ('legacy-draft','articles');
INSERT INTO content.translations
    (translation_id,collection_key,record_id,language_code,draft,draft_model_version)
VALUES
    ('legacy-pl','articles','legacy-draft','pl','{"title":"Żniwa","illustration":{"id":3}}',2),
    ('legacy-en','articles','legacy-draft','en','{"title":"Neighbour"}',1);
SQL
        local legacy="SELECT to_jsonb(t) FROM content.translations t
            WHERE translation_id IN ('tr_203','legacy-pl') ORDER BY translation_id"
        sql -c "$legacy" > "$scratch/legacy"
        NODE_EXTRA_CA_CERTS="$EDGE_CERT" with_credentials node --test \
            sdk/studio/consumer/editorial.test.ts
        sql -c "$legacy" | cmp "$scratch/legacy" -
        [[ $(sql -c "SELECT languages FROM studio.editorial_audit
            WHERE record_id IN ('r_102','legacy-draft')") == '{en}' ]]
        editorial_checks
    fi
}

sign_in() {
    local login=$1
    edge_request -f -b "$scratch/cookies" -c "$scratch/cookies" "$STUDIO_URL/api/v1/studio/csrf" \
        | jq -er '"X-CSRF-Token: " + .csrfToken' > "$scratch/token"
    jq -n --arg login "$login" --rawfile password "$scratch/$login" \
        '{login: $login, password: ($password | rtrimstr("\n"))}' \
        | edge_request -f -b "$scratch/cookies" -c "$scratch/cookies" \
            -H "@$scratch/token" -H "Origin: $STUDIO_URL" -H 'Content-Type: application/json' \
            --data-binary @- "$STUDIO_URL/api/v1/studio/session" -o /dev/null
}

session() {
    edge_request -b "$scratch/cookies" "$STUDIO_URL/api/v1/studio/session" "$@"
}

check_revocation() {
    touch "$scratch/cookies"
    sign_in editor
    snapshot_messages
    workspace SAE
    cp "$scratch/cookies" "$scratch/previous"
    sign_in editor
    request_messages 401 'workspace?locale=ru' -b "$scratch/previous"
    [[ $(edge_request -b "$scratch/previous" "${status_only[@]}" \
        "$STUDIO_URL/api/v1/studio/session") == 401 ]]
    session -f | jq -er '"X-CSRF-Token: " + .csrfToken' > "$scratch/token"
    sql -c "UPDATE studio.sessions SET expires_at=now()-interval '1 second'
        WHERE login_name='editor'"
    request_messages 401 'workspace?locale=ru&extra=1' -b "$scratch/cookies"
    expect_denied_editorial 401
    [[ $(session "${status_only[@]}") == 401 ]]
    sign_in publisher
    check_ui_catalog
    session -f | jq -er '"X-CSRF-Token: " + .csrfToken' > "$scratch/token"
    session -f | jq -e 'any(.permissions[]; .action=="publish")' >/dev/null
    sql -c "UPDATE studio.assignments SET role_key='editor' WHERE login_name='publisher'"
    session -f | jq -e '.permissions == [{"collection":"articles","action":"edit"}]' >/dev/null
    workspace SAE
    check_demoted_publisher
    sql -c "UPDATE studio.assignments SET collection_key='news' WHERE login_name='publisher'"
    workspace SE
    sql -c "DELETE FROM studio.assignments WHERE login_name='publisher'"
    workspace S
    expect_denied_editorial 403
    session -f | jq -e '.permissions == []' >/dev/null
    sql -c "DELETE FROM studio.sessions WHERE login_name='publisher'"
    request_messages 401 'workspace?locale=ru&extra=1' -b "$scratch/cookies"
    expect_denied_editorial 401
    [[ $(session "${status_only[@]}") == 401 ]]
}

check_outage() {
    [[ $(session "${status_only[@]}") == 503 ]]
    [[ $(session -X DELETE -H "@$scratch/token" -H "Origin: $STUDIO_URL" \
        "${status_only[@]}") == 503 ]]
    request_messages 503 'login?locale=ru'
    request_messages 503 'workspace?locale=ru' -b "$scratch/cookies"
    expect_denied_editorial 503
    local cookie
    cookie=$(awk '$6=="__Host-studio-session" {print $6 "=" $7}' "$scratch/cookies")
    STUDIO_SESSION_COOKIE="$cookie" studio_consumer outage
}

#!/usr/bin/env bash
# Sourced by studio.sh on the disposable HTTPS cluster.
set -euo pipefail

# Keep the visibility oracle independent of the application's key lists.
snapshot_messages() {
    sql -c "SELECT jsonb_object_agg(language_code, texts) FROM (
        SELECT language_code, jsonb_object_agg(message_key, message_text) AS texts
        FROM studio.ui_messages GROUP BY language_code
    ) AS catalog" > "$scratch/texts"
    cat > "$scratch/groups" <<'JSON'
{
    "L": [
        "admin.login.title", "admin.login.user", "admin.login.password", "admin.login.submit",
        "admin.login.denied", "admin.login.expired", "ui.language", "ui.theme", "ui.light",
        "ui.dark", "ui.loading", "ui.unavailable", "ui.retry", "ui.invalid"
    ],
    "S": [
        "admin.logout", "admin.noAccess", "admin.accessChanged", "admin.logoutFailed"
    ],
    "A": [
        "admin.collection.articles"
    ],
    "E": [
        "admin.list.records", "admin.list.create", "admin.list.empty", "admin.list.noResults",
        "admin.list.reset", "admin.list.all", "admin.list.state", "admin.list.previous",
        "admin.list.next", "admin.list.total", "admin.list.open", "admin.list.back",
        "admin.list.noAddress", "admin.editor.new", "admin.editor.language",
        "admin.editor.add", "admin.editor.draft", "admin.editor.ready",
        "admin.editor.published", "admin.editor.live", "admin.editor.slug",
        "admin.editor.private", "admin.editor.required", "admin.editor.save",
        "admin.editor.scope", "admin.editor.saved", "admin.editor.unsaved",
        "admin.editor.discard", "admin.editor.stay", "admin.editor.prepare",
        "admin.editor.prepareScope", "admin.editor.saveFirst", "admin.editor.readOnly",
        "admin.editor.fieldError", "admin.editor.addressError", "admin.editor.missing",
        "admin.editor.revisionConflict", "admin.editor.modelConflict",
        "admin.editor.slugConflict", "admin.editor.notReady", "admin.editor.reload",
        "admin.editor.unknown"
    ],
    "P": [
        "admin.publish.action", "admin.publish.review", "admin.publish.confirm",
        "admin.publish.cancel", "admin.publish.done"
    ]
}
JSON
    jq -e --slurpfile groups "$scratch/groups" '
        ($groups[0] | add | unique) as $keys |
        ($keys | length) == 66 and keys == ["en","kk","pl","ru"] and
        all(.[]; keys == $keys and all(.[]; type == "string" and test("\\S")))
    ' "$scratch/texts" >/dev/null
}

request_messages() {
    local expected=$1 resource=$2 status
    shift 2
    status=$(edge_request -D "$scratch/ui-headers" -o "$scratch/ui-body" -w '%{http_code}' \
        "$STUDIO_URL/api/v1/studio/ui/$resource" "$@")
    if [[ $status != "$expected" ]]; then
        echo "Studio UI $resource expected $expected, received $status" >&2
        return 1
    fi
    tr -d '\r' < "$scratch/ui-headers" > "$scratch/ui-fields"
    grep -Eiq '^content-type: application/json(;|$)' "$scratch/ui-fields"
    grep -iq '^cache-control: no-store$' "$scratch/ui-fields"
    if grep -iq '^set-cookie:' "$scratch/ui-fields"; then
        echo 'Unexpected cookie in Studio UI response' >&2
        return 1
    fi
    if [[ $expected != 200 ]]; then
        jq -e --arg status "$expected" '
            . == {code: ({"400":"invalid_request", "401":"unauthenticated",
                "503":"storage_unavailable"}[$status])}
        ' "$scratch/ui-body" >/dev/null
    fi
}

expect_messages() {
    local endpoint=$1 locale=$2 groups=$3
    shift 3
    request_messages 200 "$endpoint?locale=$locale" "$@"
    jq -e --arg locale "$locale" --arg grants "$groups" \
        --slurpfile groups "$scratch/groups" --slurpfile texts "$scratch/texts" '
        [$grants | split("")[] as $g | $groups[0][$g][]] as $keys |
        . == {locale: $locale, messages: ($texts[0][$locale] |
            with_entries(select(.key as $k | $keys | index($k))))}
    ' "$scratch/ui-body" >/dev/null
}

workspace() {
    local groups=$1
    expect_messages workspace ru "$groups" -b "$scratch/cookies"
}

check_ui_hosts() {
    local path
    # Explicitly send the Studio cookie even though it is host-only.
    awk '$6=="__Host-studio-session" {print "Cookie: " $6 "=" $7}' \
        "$scratch/cookies" > "$scratch/ui-cookie"
    [[ -s $scratch/ui-cookie ]]
    for path in /api/v1/studio/ui/{login,workspace}'?locale=ru'; do
        [[ $(edge_request "${status_only[@]}" "$PUBLIC_URL$path") == 404 ]]
        [[ $(edge_request "${status_only[@]}" "$PUBLIC_URL$path" -H "@$scratch/ui-cookie") == 404 ]]
        [[ $(edge_request "${status_only[@]}" "$STUDIO_URL$path" \
            -H "Host: unknown.localhost:$EDGE_PORT") == 421 ]]
    done
    awk '{print $0 "; " $2}' "$scratch/ui-cookie" > "$scratch/ui-duplicate"
    request_messages 401 'workspace?locale=ru' -H "@$scratch/ui-duplicate"
}

check_ui_parameters() {
    local query
    for query in '' 'locale=' 'locale=RU' 'locale=fr' 'locale=ru&locale=ru' \
        'locale=en&role=publisher'; do
        request_messages 400 "login?$query"
        request_messages 400 "workspace?$query" -b "$scratch/cookies"
    done
    request_messages 401 'workspace?locale=en&role=publisher'
    request_messages 401 'workspace?locale=ru' -b '__Host-studio-session=invalid'
}

check_ui_translations() {
    # Mutate only this test database and restore its exact initial rows.
    sql -c "COPY (SELECT * FROM studio.ui_messages
        WHERE message_key IN ('ui.retry', 'admin.logout') AND language_code IN ('ru', 'pl'))
        TO STDOUT" > "$scratch/restore"
    sql -1 <<'SQL'
INSERT INTO studio.ui_messages (message_key, language_code, message_text)
VALUES ('admin.login.hidden', 'ru', 'PRIVATE_LOGIN'), ('admin.editor.hidden', 'ru', 'PRIVATE_EDIT');
DELETE FROM studio.ui_messages WHERE message_key IN ('ui.retry', 'admin.logout')
    AND language_code = 'pl';
SQL
    expect_messages login ru L
    workspace SAEP
    sql -c "UPDATE studio.ui_messages SET message_text = 'Changed'
        WHERE message_key = 'ui.retry' AND language_code = 'ru'"
    request_messages 200 'login?locale=pl'
    jq -e '.locale == "pl" and .messages["ui.retry"] == "Changed" and
        (.messages | length) == 14' "$scratch/ui-body" >/dev/null
    request_messages 200 'workspace?locale=pl' -b "$scratch/cookies"
    jq -e '.locale == "pl" and .messages["admin.logout"] == "Выйти" and
        (.messages | length) == 52' "$scratch/ui-body" >/dev/null
    sql -c "DELETE FROM studio.ui_messages WHERE message_key = 'admin.logout'
        AND language_code = 'ru'"
    request_messages 503 'workspace?locale=pl' -b "$scratch/cookies"
    request_messages 200 'login?locale=pl'
    sql -c "DELETE FROM studio.ui_messages WHERE message_key = 'ui.retry' AND language_code = 'ru'"
    request_messages 503 'login?locale=pl'
    sql -c "COPY studio.ui_messages FROM STDIN" < "$scratch/restore"
    sql -c "DELETE FROM studio.ui_messages
        WHERE message_key IN ('admin.login.hidden', 'admin.editor.hidden')"
    expect_messages login pl L
    expect_messages workspace pl SAEP -b "$scratch/cookies"
}

check_ui_catalog() {
    local locale
    check_ui_hosts
    check_ui_parameters
    for locale in ru en pl kk; do
        expect_messages login "$locale" L
        expect_messages login "$locale" L -b '__Host-studio-session=invalid'
        expect_messages login "$locale" L -b "$scratch/cookies"
        expect_messages workspace "$locale" SAEP -b "$scratch/cookies"
    done
    check_ui_translations
    echo 'Studio message catalogs matched all four locales and rejected invalid requests'
}

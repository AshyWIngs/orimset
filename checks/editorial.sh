#!/usr/bin/env bash
# Sourced only by the disposable Studio harness.
set -euo pipefail

check_studio_contract() {
    jq -e '
        "/api/v1/studio/collections/{collection}" as $base |
        ($base + "/records") as $records |
        ($records + "/{id}") as $record |
        ($record + "/translations/{locale}") as $translation |
        .paths | with_entries(.value |= keys) == {
            "/api/v1/studio/csrf": ["get"],
            "/api/v1/studio/session": ["delete","get","post"],
            "/api/v1/studio/ui/login": ["get"],
            "/api/v1/studio/ui/workspace": ["get"],
            ($base + "/model"): ["get"],
            ($records): ["get","post"],
            ($record): ["get","patch"],
            ($translation + "/ready"): ["post"],
            ($translation + "/publish"): ["post"]
        }' "$scratch/studio.json" >/dev/null
    [[ $(edge_request "${status_only[@]}" \
        "$PUBLIC_URL/api/v1/studio/collections/articles/records") == 404 ]]
}

expect_denied_editorial() {
    local status=$1 records="$STUDIO_URL/api/v1/studio/collections/articles/records"
    local id
    id=$(<"$scratch/article-id")
    local -a flags=(-b "$scratch/cookies" "${status_only[@]}")
    [[ $(edge_request "${flags[@]}" "$records/$id") == "$status" ]]
    flags+=(-H "@$scratch/token" -H "Origin: $STUDIO_URL" -H 'Content-Type: application/json')
    [[ $(edge_request "${flags[@]}" -X PATCH -d '{}' "$records/$id") == "$status" ]]
    [[ $(edge_request "${flags[@]}" -d '{}' "$records/$id/translations/pl/publish") == "$status" ]]
}

# Keep independent sessions, including two publisher sessions for the release race.
staff_session() {
    local account=$1 handle=$2
    : > "$scratch/cookies"
    sign_in "$account"
    session -f | jq -er '"X-CSRF-Token: " + .csrfToken' > "$scratch/$handle.header"
    mv "$scratch/cookies" "$scratch/$handle.jar"
}

command_status() {
    local staff=$1 method=$2 target=$3 body=$4 output=$5
    shift 5
    edge_request -b "$scratch/$staff.jar" -H "@$scratch/$staff.header" \
        -H "Origin: $STUDIO_URL" -H 'Content-Type: application/json' \
        -X "$method" -d "$body" -o "$scratch/$output" -w '%{http_code}' "$target" "$@"
}

expect_command() {
    local expected=$1 actual
    shift
    actual=$(command_status "$1" "$2" "$3" "$4" result)
    if [[ $actual != "$expected" ]]; then
        echo "Studio $2 $3 expected $expected, received $actual" >&2
        exit 1
    fi
}

# Exercise malformed data that a typed client cannot express.
reject_bad_input() {
    local method=$1 target=$2 expected=$3 bad
    local batch='"translations":[{"locale":"pl","fields":{"title":"New"}},{"locale":"en","fields":null}]'
    for bad in '{' \
        "{${expected}\"modelVersion\":1,$batch}" \
        "{${expected}\"modelVersion\":1,\"author\":\"publisher\",\"translations\":[{\"locale\":\"pl\"}]}" \
        "{${expected}\"modelVersion\":1,\"translations\":[{\"locale\":\"pl\",\"fields\":{\"title\":2}}]}" \
        "{${expected}\"modelVersion\":1,\"translations\":[{\"locale\":\"pl\",\"locale\":\"en\"}]}"; do
        expect_command 400 red1 "$method" "$target" "$bad"
        jq -e '. == {code:"invalid_request"}' "$scratch/result" >/dev/null
    done
}

# Hold the record until both HTTPS requests reach PostgreSQL. A sequential
# replay with an obsolete revision would not exercise the waiting writer.
race_commands() {
    local method=$1 target=$2 left=$3 right=$4 first=$5 second=$6
    local locker a b loser blocked=0
    local signal="$scratch/$method-release" barrier="$scratch/$method-locked"
    (
        printf "BEGIN; SELECT 1 FROM content.records WHERE record_id='%s' FOR UPDATE;\n" "$id"
        printf '\\echo locked\n'
        for _ in {1..300}; do
            [[ ! -e $signal ]] || break
            sleep 0.02
        done
        printf 'COMMIT;\n'
    ) | sql > "$barrier" &
    locker=$!
    for _ in {1..100}; do
        if grep -q locked "$barrier" 2>/dev/null; then break; fi
        sleep 0.02
    done
    grep -q locked "$barrier"
    command_status "$left" "$method" "$target" "$first" left > "$scratch/status-a" &
    a=$!
    command_status "$right" "$method" "$target" "$second" right > "$scratch/status-b" &
    b=$!
    for _ in {1..60}; do
        blocked=$(PGUSER=postgres sql -c "SELECT count(*) FROM pg_stat_activity
            WHERE datname=current_database() AND usename='studio_api' AND wait_event_type='Lock'")
        [[ $blocked != 2 ]] || break
        sleep 0.02
    done
    touch "$signal"
    wait "$locker"
    wait "$a"
    wait "$b"
    [[ $blocked == 2 ]]
    case "$(<"$scratch/status-a") $(<"$scratch/status-b")" in
        '200 409') winner=left; loser=right ;;
        '409 200') winner=right; loser=left ;;
        *) echo "Expected one $method winner and one conflict" >&2; exit 1 ;;
    esac
    jq -e '. == {code:"revision_conflict"}' "$scratch/$loser" >/dev/null
}

start_editorial_portal() {
    # This opt-in pass runs separately from the portal recovery suite.
    local port
    make portal
    env -i NODE_ENV=production NUXT_API_URL="$API_URL" NITRO_HOST=127.0.0.1 NITRO_PORT=0 \
        "$(command -v node)" web/.output/server/index.mjs > "$scratch/nuxt" &
    portal_pid=$!
    trap 'kill "$portal_pid" 2>/dev/null || true; wait "$portal_pid" || true' EXIT
    for _ in {1..200}; do
        kill -0 "$portal_pid"
        port=$(sed -nE 's|.*Listening on .*127\.0\.0\.1:([0-9]+).*|\1|p' "$scratch/nuxt")
        if [[ $port =~ ^[1-9][0-9]{0,4}$ ]] && (( port <= 65535 )); then
            # Both servers use the harness-validated loopback origin on distinct ports.
            portal="${API_URL%:*}:$port"
            return
        fi
        sleep 0.05
    done
    echo 'Editorial SSR did not become ready' >&2
    exit 1
}

check_publication() {
    local version=$1 body=$2 absent=$3
    local url="$PUBLIC_URL/api/v1/content/articles/sad-jesienia"
    edge_request -f "$url?locale=pl" -o "$scratch/article"
    jq -e --arg id "$id" --arg body "$body" --argjson version "$version" '
        .recordId == $id and .locale == "pl" and .publicationVersion == $version
        and [.fields[].key] == ["title","summary","body"]
        and .fields[1].value == null and .fields[2].value == $body
        and .fields[2].label == "Treść"' "$scratch/article" >/dev/null
    [[ $(edge_request "${status_only[@]}" "$url?locale=en") == 404 ]]
    local -a artifacts=("$scratch/article")
    if [[ -n $portal ]]; then
        kill -0 "$portal_pid"
        curl -fsS "$portal/pl/articles/sad-jesienia" > "$scratch/pl"
        grep -Fq "$body" "$scratch/pl"
        [[ $(curl -sS -o "$scratch/en" -w '%{http_code}' \
            "$portal/en/articles/sad-jesienia") == 404 ]]
        artifacts+=("$scratch/pl" "$scratch/en")
    fi
    if grep -Eqi "$absent|internal_key|EDITOR_ONLY|EN_DRAFT|csrf|__Host-|/studio/|admin\." \
        "${artifacts[@]}"; then
        echo 'Unpublished or private data in visitor response' >&2
        exit 1
    fi
}

check_editorial_audit() {
    sql -c "SELECT json_agg(json_build_array(command_name,login_name,languages,
            previous_revision,new_revision,publication_version) ORDER BY new_revision)
        FROM studio.editorial_audit WHERE record_id='$id' AND collection_key='articles'
            AND model_version=1 AND occurred_at <= clock_timestamp()" |
        jq -e 'sort_by(.[4]) | map(.[2] |= sort) == [
            ["create","editor",["en","pl"],0,1,null],
            ["update","editor",["pl"],1,2,null],
            ["ready","editor",["pl"],2,3,null],
            ["publish","publisher",["pl"],3,4,1],
            ["update","editor",["pl"],4,5,null],
            ["ready","editor",["pl"],5,6,null],
            ["update","editor",["en"],6,7,null],
            ["ready","editor",["pl"],7,8,null],
            ["update","editor",["en"],8,9,null],
            ["publish","publisher",["pl"],9,10,2]
        ]' >/dev/null
    [[ $(sql -c "SELECT created_by FROM content.records WHERE record_id='$id'") == editor ]]
    [[ $(sql -c "SELECT count(*) FROM content.releases r JOIN content.translations t
        USING (translation_id) WHERE t.record_id='$id'") == 2 ]]
    [[ $(sql -c "SELECT count(*) FROM content.release_fields f JOIN content.translations t
        USING (translation_id) WHERE t.record_id='$id' AND f.field_key='internal_key'") == 0 ]]
}

check_address_size() {
    local address record
    address=$(openssl rand -hex 3000)
    expect_command 201 red1 POST "$records" "{\"modelVersion\":1,\"translations\":[
        {\"locale\":\"pl\",\"slug\":\"$address\",\"fields\":{\"title\":\"Sad\",\"body\":\"Jabłka.\"}}]}"
    record=$(jq -er '.id' "$scratch/result")
    [[ $record =~ ^[a-zA-Z0-9_-]+$ ]]
    expect_command 422 red1 POST "$records/$record/translations/pl/ready" \
        '{"modelVersion":1,"expectedRevision":1}'
    jq -e '. == {code:"invalid_field",locale:"pl",key:"slug"}' "$scratch/result" >/dev/null
    [[ $(sql -c "SELECT count(*) FROM studio.editorial_audit WHERE record_id='$record'") == 1 ]]
    [[ $(sql -c "SELECT revision FROM content.records WHERE record_id='$record'") == 1 ]]
}

# Compare the complete disposable editorial data, excluding session housekeeping.
editorial_snapshot() {
    sql <<'SQL' | LC_ALL=C sort
SELECT 'record', to_jsonb(r) FROM content.records r;
SELECT 'translation', to_jsonb(t) FROM content.translations t;
SELECT 'release', to_jsonb(r) FROM content.releases r;
SELECT 'field', to_jsonb(f) FROM content.release_fields f;
SELECT 'audit', to_jsonb(a) FROM studio.editorial_audit a;
SQL
}

check_batch_rejection() {
    jq -e '.components.schemas.TranslationChange |
        (.required | index("fields") == null) and
        .properties.fields.type == "object" and
        (.properties.fields.additionalProperties.type | sort == ["null","string"])' \
        "$scratch/studio.json" >/dev/null
    editorial_snapshot > "$scratch/before-rejection"
    reject_bad_input POST "$records" ''
    reject_bad_input PATCH "$record" '"expectedRevision":1,'
    editorial_snapshot | cmp "$scratch/before-rejection" -
}

check_approval() {
    local state=$1
    local -a get=(-f -b "$scratch/red1.jar")
    edge_request "${get[@]}" "$record" | jq -e --arg state "$state" \
        'any(.translations[]; .locale=="pl" and .state==$state)' >/dev/null
    edge_request "${get[@]}" "$records?limit=100" > "$scratch/list"
    jq -e --arg id "$id" --arg state "$state" '
        .total==(.items|length) and any(.items[]; .id==$id and
            any(.translations[]; .locale=="pl" and .state==$state))' "$scratch/list" >/dev/null
    # Derive the filtered page and count independently from the full fixture list.
    jq '[.items[] | select(any(.translations[]; .locale=="pl" and .state=="ready"))]' \
        "$scratch/list" > "$scratch/approved"
    edge_request "${get[@]}" "$records?locale=pl&state=ready&limit=1" |
        jq -e --slurpfile expected "$scratch/approved" \
            '.total==($expected[0]|length) and .items==$expected[0][:1]' >/dev/null
    edge_request "${get[@]}" "$records?locale=pl&state=ready&limit=100" |
        jq -e --slurpfile expected "$scratch/approved" \
            '.total==($expected[0]|length) and .items==$expected[0]' >/dev/null
}

check_stale_approval() {
    check_approval draft
    expect_command 409 pub1 POST "$publish" "$approval"
    jq -e '.code=="not_ready"' "$scratch/result" >/dev/null
}

check_preparation() {
    check_approval ready
    sql -c "UPDATE content.translations
        SET draft=jsonb_set(draft,'{body}',to_jsonb('Changed externally'::text))
        WHERE record_id='$id' AND language_code='pl'"
    check_stale_approval
    sql -c "UPDATE content.translations SET draft=jsonb_set(draft,'{body}',to_jsonb('$next'::text))
        WHERE record_id='$id' AND language_code='pl'"
    check_approval ready

    local label="collection_key='articles' AND model_version=1 AND language_code='pl'
        AND field_key='title'"
    sql -c "UPDATE content.field_labels SET field_label='Nagłówek' WHERE $label"
    check_stale_approval
    expect_command 200 red1 PATCH "$record" '{"modelVersion":1,"expectedRevision":6,
        "translations":[{"locale":"en","fields":{"summary":null}}]}'
    jq -e 'any(.translations[]; .locale=="pl" and .state=="draft")' "$scratch/result" >/dev/null
    expect_command 200 red1 POST "$ready" '{"modelVersion":1,"expectedRevision":7}'
    expect_command 200 red1 PATCH "$record" '{"modelVersion":1,"expectedRevision":8,
        "translations":[{"locale":"en","slug":"autumn-orchard"}]}'
    jq -e 'any(.translations[]; .locale=="pl" and .state=="ready")' "$scratch/result" >/dev/null
    edge_request -f -b "$scratch/red1.jar" "$record" | jq -e '
        any(.translations[]; .locale=="en" and .fields=={title:"EN_DRAFT",summary:null}
            and .slug=="autumn-orchard")' >/dev/null
    check_approval ready
    check_publication 1 "$body" "$next"
    jq -e '.fields[0].label=="Tytuł"' "$scratch/article" >/dev/null
    expect_command 200 pub1 POST "$publish" \
        '{"modelVersion":1,"expectedRevision":9,"slug":"sad-jesienia"}'
    sql -c "UPDATE content.field_labels SET field_label='Tytuł' WHERE $label"
    check_publication 2 "$next" "$body"
    jq -e '.fields[0].label=="Nagłówek"' "$scratch/article" >/dev/null
}

check_material_languages() {
    local base="$STUDIO_URL/api/v1/studio/collections"
    sql -1 <<'SQL'
INSERT INTO content.collections VALUES ('french',true),('empty',true);
INSERT INTO content.models VALUES ('french',1,true),('empty',1,true);
INSERT INTO content.locales VALUES ('french','fr');
INSERT INTO studio.assignments VALUES ('editor','french','editor'),('editor','empty','editor');
SQL
    edge_request -f -b "$scratch/red1.jar" "$base/french/model" |
        jq -e '.locales==["fr"]' >/dev/null
    edge_request -f -b "$scratch/red1.jar" "$base/empty/model" |
        jq -e '.locales==[]' >/dev/null
    editorial_snapshot > "$scratch/language-data"
    local collection
    for collection in french empty; do
        expect_command 400 red1 POST "$base/$collection/records" \
            '{"modelVersion":1,"translations":[{"locale":"pl"}]}'
        jq -e '. == {code:"invalid_request"}' "$scratch/result" >/dev/null
    done
    editorial_snapshot | cmp "$scratch/language-data" -
    sql -c "DELETE FROM studio.assignments WHERE login_name='editor'
        AND collection_key IN ('french','empty')"
}

check_disabled_language() {
    local id record changes
    local version='"modelVersion":1,"expectedRevision":1'
    local pl='{"locale":"pl","fields":{"title":"Nowy tytuł"}}'
    local en='{"locale":"en","fields":{"title":"Edited"}}'
    expect_command 201 red1 POST "$records" '{"modelVersion":1,"translations":[
        {"locale":"pl","fields":{"title":"Tytuł"}},
        {"locale":"en","slug":"original","fields":{"title":"Original"}}]}'
    id=$(jq -er '.id' "$scratch/result")
    [[ $id =~ ^[a-zA-Z0-9_-]+$ ]]
    record="$records/$id"
    sql -c "DELETE FROM content.locales WHERE collection_key='articles' AND language_code='en'"
    edge_request -f -b "$scratch/red1.jar" "$record" | jq -e '
        .revision==1 and .model.modelVersion==1 and .model.locales==["pl"] and
        any(.translations[]; .locale=="en" and .editable==false and
            has("fields") and .fields==null)' >/dev/null
    editorial_snapshot > "$scratch/before-disabled"
    for changes in "$en" "$pl,$en"; do
        expect_command 409 red1 PATCH "$record" "{${version},\"translations\":[$changes]}"
        jq -e '. == {code:"model_conflict"}' "$scratch/result" >/dev/null
    done
    expect_command 409 red1 POST "$record/translations/en/ready" "{$version}"
    jq -e '. == {code:"model_conflict"}' "$scratch/result" >/dev/null
    expect_command 409 pub1 POST "$record/translations/en/publish" "{${version},\"slug\":\"original\"}"
    jq -e '. == {code:"model_conflict"}' "$scratch/result" >/dev/null
    for changes in '{"locale":"fr"}' "$pl,$pl"; do
        expect_command 400 red1 PATCH "$record" "{${version},\"translations\":[$changes]}"
        jq -e '. == {code:"invalid_request"}' "$scratch/result" >/dev/null
    done
    editorial_snapshot | cmp "$scratch/before-disabled" -

    expect_command 200 red1 PATCH "$record" "{${version},\"translations\":[$pl]}"
    sql -c "INSERT INTO content.locales VALUES ('articles','en')"
    edge_request -f -b "$scratch/red2.jar" "$record" | jq -e '
        .revision==2 and any(.translations[]; .locale=="pl" and .fields.title=="Nowy tytuł") and
        any(.translations[]; .locale=="en" and .fields.title=="Original")' >/dev/null
    [[ $(sql -c "SELECT languages FROM studio.editorial_audit
        WHERE record_id='$id' AND new_revision=2 AND command_name='update'") == '{pl}' ]]
    echo 'Studio rejected disabled English atomically and saved Polish alone'
}

check_release_number() {
    local path="$records/harvest/translations/pl"
    sql -1 <<'SQL'
INSERT INTO content.records (record_id,collection_key) VALUES ('harvest','articles');
INSERT INTO content.translations (translation_id,collection_key,record_id,language_code)
VALUES ('harvest-pl','articles','harvest','pl');
INSERT INTO content.releases
SELECT collection_key,'harvest-pl',publication_version,language_code,model_version,'zbiory',is_live
FROM content.releases WHERE translation_id='tr_201' AND publication_version IN (7,8);
INSERT INTO content.release_fields
SELECT collection_key,'harvest-pl',publication_version,model_version,field_key,field_type,
    is_required,field_label,field_value
FROM content.release_fields WHERE translation_id='tr_201' AND publication_version IN (7,8);
SQL
    local versions="SELECT publication_version,is_live FROM content.releases
        WHERE translation_id='harvest-pl' ORDER BY publication_version"
    [[ $(sql -c "$versions") == $'7|t\n8|f' ]]
    expect_command 200 red1 POST "$path/ready" '{"modelVersion":1,"expectedRevision":1}'
    expect_command 200 pub1 POST "$path/publish" \
        '{"modelVersion":1,"expectedRevision":2,"slug":"zbiory"}'
    jq -e '.publicationVersion==9 and .revision==3' "$scratch/result" >/dev/null
    [[ $(sql -c "$versions") == $'7|f\n8|f\n9|t' ]]
    [[ $(sql -c "SELECT publication_version FROM studio.editorial_audit
        WHERE record_id='harvest' AND command_name='publish'") == 9 ]]
    edge_request -f "$PUBLIC_URL/api/v1/content/articles/zbiory?locale=pl" |
        jq -e '.recordId=="harvest" and .publicationVersion==9' >/dev/null
    # Remove only the copied history that the later portal fixture would reactivate.
    sql -1 <<'SQL'
DELETE FROM content.release_fields WHERE translation_id='harvest-pl' AND publication_version=8;
DELETE FROM content.releases WHERE translation_id='harvest-pl' AND publication_version=8;
SQL
    expect_command 200 red1 POST "$path/ready" '{"modelVersion":1,"expectedRevision":3}'
    echo 'Studio published release 9 after live 7 and retired 8'
}

check_demoted_publisher() {
    local path="$STUDIO_URL/api/v1/studio/collections/articles/records/harvest"
    local -a auth=(-b "$scratch/cookies" -H "@$scratch/token" -H "Origin: $STUDIO_URL"
        -H 'Content-Type: application/json')
    editorial_snapshot > "$scratch/approved-data"
    [[ $(edge_request "${auth[@]}" -o "$scratch/revoked" -w '%{http_code}' \
        -d '{"modelVersion":1,"expectedRevision":4,"slug":"zbiory"}' \
        "$path/translations/pl/publish") == 403 ]]
    jq -e '. == {code:"forbidden"}' "$scratch/revoked" >/dev/null
    editorial_snapshot | cmp "$scratch/approved-data" -
    edge_request -f "${auth[@]}" -X PATCH -d '{"modelVersion":1,"expectedRevision":4,
        "translations":[{"locale":"pl","fields":{"title":"Późne zbiory"}}]}' "$path" |
        jq -e '.revision==5 and .translations[0].state=="draft"' >/dev/null
    echo 'Studio demotion denied publication and retained edit access in the same session'
}

editorial_checks() (
    local records="$STUDIO_URL/api/v1/studio/collections/articles/records"
    local id record ready publish winner
    # The subshell owns the optional Nuxt process and never inherits a destination.
    portal=''
    local first='{"modelVersion":1,"expectedRevision":1,"translations":[{"locale":"pl",
        "fields":{"body":"Dojrzewają gruszki."}}]}'
    local other='{"modelVersion":1,"expectedRevision":1,"translations":[{"locale":"pl",
        "fields":{"body":"Dojrzewają jabłka."}}]}'
    local body next='Zbieramy ostatnie owoce.'
    if [[ ${EDITORIAL_SSR:-} == 1 ]]; then start_editorial_portal; fi
    staff_session editor red1
    staff_session editor red2
    staff_session publisher pub1
    staff_session publisher pub2
    expect_command 201 red1 POST "$records" '{"modelVersion":1,"translations":[
        {"locale":"pl","slug":"sad-jesienia","fields":{"title":"Sad jesienią",
            "internal_key":"EDITOR_ONLY"}},
        {"locale":"en","slug":"sad-jesienia","fields":{"title":"EN_DRAFT","summary":"Remove this"}}]}'
    id=$(jq -er 'select(.revision==1) | .id' "$scratch/result")
    [[ $id =~ ^[a-zA-Z0-9_-]+$ ]]
    echo "$id" > "$scratch/article-id"
    record="$records/$id"
    ready="$record/translations/pl/ready"
    publish="$record/translations/pl/publish"
    for header in "Origin: $STUDIO_URL" "@$scratch/red1.header"; do
        [[ $(command_status red1 PATCH "$record" "$first" rejected -H "$header") == 403 ]]
        [[ $(command_status red1 POST "$ready" '{}' rejected -H "$header") == 403 ]]
    done
    check_batch_rejection
    race_commands PATCH "$record" red1 red2 "$first" "$other"
    if [[ $winner == left ]]; then body='Dojrzewają gruszki.'; else body='Dojrzewają jabłka.'; fi
    edge_request -f -b "$scratch/red2.jar" "$record" | jq -e --arg body "$body" '
        .revision == 2 and any(.translations[]; .locale=="pl" and .fields.body==$body)' >/dev/null
    expect_command 200 red1 POST "$ready" '{"modelVersion":1,"expectedRevision":2}'
    local approval='{"modelVersion":1,"expectedRevision":3,"slug":"sad-jesienia"}'
    race_commands POST "$publish" pub1 pub2 "$approval" "$approval"
    check_publication 1 "$body" "$next"
    expect_command 200 red1 PATCH "$record" '{"modelVersion":1,"expectedRevision":4,
        "translations":[{"locale":"pl","fields":{"body":"Zbieramy ostatnie owoce."}}]}'
    expect_command 409 pub1 POST "$publish" \
        '{"modelVersion":1,"expectedRevision":5,"slug":"sad-jesienia"}'
    jq -e '.code=="not_ready"' "$scratch/result" >/dev/null
    check_publication 1 "$body" "$next"
    expect_command 200 red1 POST "$ready" '{"modelVersion":1,"expectedRevision":5}'
    approval='{"modelVersion":1,"expectedRevision":6,"slug":"sad-jesienia"}'
    # Fail at the audit insert, after attempting the live switch.
    PGUSER=content_owner sql -c 'REVOKE INSERT (publication_version) ON studio.editorial_audit FROM studio_api'
    expect_command 503 pub1 POST "$publish" "$approval"
    PGUSER=content_owner sql -c 'GRANT INSERT (publication_version) ON studio.editorial_audit TO studio_api'
    jq -e '. == {code:"storage_unavailable"}' "$scratch/result" >/dev/null
    check_publication 1 "$body" "$next"
    check_preparation
    check_editorial_audit
    check_address_size
    check_material_languages
    check_disabled_language
    check_release_number
    echo 'Studio concurrent writes, publication, rollback and audit verified'
)

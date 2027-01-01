#!/usr/bin/env bash
# Sourced only by the disposable database harness.
set -euo pipefail

reject() {
    local state=$1 statement=$2
    if sql -v VERBOSITY=verbose -c "$statement" 2>"$scratch/rejected"; then
        echo "Expected SQLSTATE $state: $statement" >&2
        exit 1
    fi
    grep -Fq "$state:" "$scratch/rejected" || { cat "$scratch/rejected" >&2; exit 1; }
}

# Inspect installed objects independently of the migration source.
[[ $(sql -c "SELECT count(*) FROM pg_class
    WHERE relnamespace = 'content'::regnamespace AND relkind IN ('r','v')
      AND relowner = 'content_owner'::regrole
      AND obj_description(oid, 'pg_class') IS NOT NULL") == 9 ]]
[[ $(sql -c "SELECT count(*) FROM pg_constraint
    WHERE connamespace = 'content'::regnamespace AND contype = 'f' AND convalidated") == 10 ]]
[[ $(sql -c "SELECT count(*) FROM pg_indexes WHERE schemaname = 'content'
    AND indexname IN ('one_live_address','one_live_translation','one_current_model')
    AND indexdef LIKE 'CREATE UNIQUE INDEX%WHERE%'") == 3 ]]

export PGUSER=content_reader
[[ $(sql -c "SELECT count(*) FROM content.publications") == 3 ]]
reject 42501 'SELECT draft FROM content.translations'
reject 42501 'DELETE FROM content.releases'
[[ $(sql -c "SELECT has_table_privilege('content.publications','UPDATE')") == f ]]
reject 42501 'CREATE TABLE public.writable (id integer)'
reject 42501 'CREATE TABLE content.writable (id integer)'
reject 42501 'CREATE TEMP TABLE writable (id integer)'
reject 42501 'CREATE SCHEMA writable'

export PGUSER=fixture
reject 23505 "UPDATE content.releases SET slug='wiosna' WHERE translation_id='tr_203'"
reject 23505 "UPDATE content.releases SET is_live=true, slug='other'
    WHERE translation_id='tr_201' AND publication_version=8"
reject 23503 "INSERT INTO content.releases VALUES ('news','tr_201',9,'pl',1,'x',false)"
reject 23503 "INSERT INTO content.releases VALUES ('articles','tr_201',9,'en',1,'x',false)"
reject 23503 "UPDATE content.release_fields SET model_version=2
    WHERE translation_id='tr_201' AND publication_version=7 AND field_key='title'"
reject 23514 "UPDATE content.release_fields SET field_value='null' WHERE field_key='body'"
reject 23514 "UPDATE content.release_fields SET field_value='42' WHERE field_key='title'"
reject 23514 "INSERT INTO content.models VALUES ('news',9007199254740992,false)"
reject 23514 "UPDATE content.releases SET slug='..' WHERE translation_id='tr_201'"
reject 23514 "INSERT INTO content.collections VALUES ('.',true)"

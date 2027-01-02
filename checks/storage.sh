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
      AND obj_description(oid, 'pg_class') IS NOT NULL") == 11 ]]
[[ $(sql -c "SELECT count(*) FROM pg_constraint
    WHERE connamespace = 'content'::regnamespace AND contype = 'f' AND convalidated") == 14 ]]
[[ $(sql -c "SELECT count(*) FROM pg_indexes WHERE schemaname = 'content'
    AND indexname IN ('one_live_address','one_live_translation','one_current_model')
    AND indexdef LIKE 'CREATE UNIQUE INDEX%WHERE%'") == 3 ]]

[[ $(sql -c "SELECT count(*) FROM pg_indexes WHERE
    (schemaname = 'studio' AND indexname IN ('audit_actor','audit_model'))
    OR (schemaname = 'content' AND indexname IN ('record_author','draft_model'))") == 4 ]]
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

[[ $(sql -c "SELECT count(*) FROM pg_class
    WHERE relnamespace = 'studio'::regnamespace AND relkind = 'r'
      AND relowner = 'content_owner'::regrole
      AND obj_description(oid, 'pg_class') IS NOT NULL") == 5 ]]
[[ $(sql -c "SELECT count(*) FROM pg_constraint
    WHERE connamespace = 'studio'::regnamespace AND contype = 'f' AND convalidated") == 6 ]]
[[ $(sql -c "SELECT count(*) FROM pg_indexes WHERE schemaname = 'studio'
    AND indexname IN ('assigned_collection_key','session_account','session_expiry')") == 3 ]]
[[ $(sql -c "SELECT count(*) FROM pg_attribute WHERE
    attrelid = 'studio.accounts'::regclass AND attname IN ('password_digest','password_salt')
    AND col_description(attrelid, attnum) IS NOT NULL") == 2 ]]
reject 23505 "INSERT INTO studio.ui_messages VALUES ('ui.retry','ru','Duplicate')"
reject 23514 "UPDATE studio.ui_messages SET message_text='   ' WHERE message_key='ui.retry'"
reject 23514 "INSERT INTO studio.ui_messages VALUES ('ui.other','fr','Other')"
reject 23514 "UPDATE studio.assignments SET role_key='admin' WHERE login_name='editor'"
reject 23503 "UPDATE studio.assignments SET collection_key='absent' WHERE login_name='editor'"
reject 23514 "INSERT INTO studio.sessions VALUES ('x','editor',now())"
reject 23514 "UPDATE studio.accounts SET password_digest='x' WHERE login_name='editor'"
export PGUSER=content_reader
reject 42501 'SELECT * FROM studio.accounts'
reject 42501 'SELECT * FROM studio.sessions'
reject 42501 'SELECT * FROM studio.assignments'
reject 42501 'SELECT * FROM studio.ui_messages'
reject 42501 'SELECT * FROM studio.editorial_audit'
reject 42501 'SELECT * FROM content.field_labels'
reject 42501 'SELECT * FROM content.locales'
export PGUSER=studio_api
[[ $(sql -c 'SELECT count(*) FROM studio.ui_messages') == 264 ]]
reject 42501 "INSERT INTO studio.ui_messages VALUES ('ui.other','ru','Other')"
reject 42501 'UPDATE studio.ui_messages SET message_text=message_text'
reject 42501 'DELETE FROM studio.ui_messages'
reject 42501 'TRUNCATE studio.ui_messages'
reject 42501 'SELECT * FROM content.publications'
[[ $(sql -c 'SELECT count(*) FROM content.translations') == 4 ]]
reject 42501 'UPDATE content.records SET created_by=NULL'
reject 42501 'UPDATE content.translations SET language_code=language_code'
reject 42501 'UPDATE content.releases SET slug=slug'
reject 42501 'UPDATE content.release_fields SET field_value=field_value'
reject 42501 'DELETE FROM content.releases'
reject 42501 'DELETE FROM content.translations'
reject 42501 'UPDATE content.field_labels SET field_label=field_label'
reject 42501 'SELECT * FROM studio.editorial_audit'
reject 42501 "UPDATE studio.editorial_audit SET command_name='ready'"
reject 42501 'INSERT INTO studio.editorial_audit (occurred_at) VALUES (now())'
reject 42501 'DELETE FROM studio.editorial_audit'
reject 42501 'TRUNCATE studio.editorial_audit'
reject 42501 'DELETE FROM studio.accounts'
reject 42501 'UPDATE studio.assignments SET role_key=role_key'
reject 42501 'UPDATE studio.sessions SET expires_at=expires_at'
reject 42501 'CREATE TABLE studio.writable (id integer)'
reject 42501 'CREATE TEMP TABLE writable (id integer)'
reject 42501 'CREATE SCHEMA writable'
export PGUSER=fixture

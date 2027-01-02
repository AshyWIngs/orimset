package migrations

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/pressly/goose/v3"
)

func upgradeDatabase(t *testing.T) *sql.DB {
	t.Helper()
	if os.Getenv("TEST_STUDIO_UPGRADE") != "1" {
		t.Skip("requires a disposable upgrade database")
	}
	ctx := t.Context()
	db, err := sql.Open("pgx", "search_path=public")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	var disposable bool
	err = db.QueryRowContext(ctx, `
SELECT current_database() = 'upgrade' AND current_user = 'content_owner'
    AND inet_server_addr() IS NULL AND to_regnamespace('content') IS NULL
    AND to_regclass('public.goose_db_version') IS NULL`).Scan(&disposable)
	if err != nil || !disposable {
		t.Fatal("expected a clean, local upgrade database")
	}
	return db
}

func seedPreview(t *testing.T) {
	t.Helper()
	db, err := sql.Open("pgx", "user=fixture search_path=public")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	seed, err := os.ReadFile("../testdata/seed.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.ExecContext(t.Context(), string(seed)); err != nil {
		t.Fatal(err)
	}
}

func checkCanceledUpgrade(t *testing.T) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := Up(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled preflight must stop before migration, got %v", err)
	}
}

func TestUpgrade(t *testing.T) {
	db := upgradeDatabase(t)
	checkCanceledUpgrade(t)
	ctx := t.Context()
	provider, err := goose.NewProvider(goose.DialectPostgres, db, scripts)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = provider.UpTo(ctx, 1); err != nil {
		t.Fatal(err)
	}
	exec := func(query string) {
		t.Helper()
		if _, err := db.ExecContext(ctx, query); err != nil {
			t.Fatal(err)
		}
	}
	reject := func() {
		t.Helper()
		if err := Up(ctx); !errors.Is(err, ErrIncompatible) {
			t.Fatalf("expected ErrIncompatible, got %v", err)
		}
	}
	exec("GRANT SELECT ON content.translations TO studio_api")
	reject()
	exec("REVOKE SELECT ON content.translations FROM studio_api")
	exec("ALTER TABLE content.collections ADD COLUMN unexpected text")
	reject()
	exec("ALTER TABLE content.collections DROP COLUMN unexpected")
	exec("ALTER TABLE content.release_fields SET UNLOGGED")
	reject()
	exec("ALTER TABLE content.release_fields SET LOGGED")

	// A v1 preview left the seed role's temporary privileges in place.
	exec("GRANT USAGE ON SCHEMA content TO fixture")
	exec("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA content TO fixture")
	seedPreview(t)
	exec("CREATE TEMP TABLE before_upgrade AS TABLE content.publications")
	reject()
	var unchanged bool
	err = db.QueryRowContext(ctx, `
SELECT to_regnamespace('studio') IS NULL
    AND (SELECT array_agg(version_id ORDER BY id) FROM public.goose_db_version)
        = ARRAY[0,1]::bigint[]`).Scan(&unchanged)
	if err != nil || !unchanged {
		t.Fatal("a rejected upgrade must leave v1 in place", err)
	}
	exec("REVOKE SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA content FROM fixture")
	exec("REVOKE USAGE ON SCHEMA content FROM fixture")
	if err = check(ctx, db); err != nil {
		t.Fatal(err)
	}
	if _, err = provider.UpTo(ctx, 2); err != nil {
		t.Fatal(err)
	}
	// Exercise Goose directly as well. A catalog change after preflight
	// must stop v3 before it refreshes either installed definition.
	exec("ALTER TABLE studio.sessions ADD COLUMN unexpected text")
	reject()
	_, err = provider.UpTo(ctx, 3)
	var failure *pgconn.PgError
	if !errors.As(err, &failure) || failure.Code != "P0001" {
		t.Fatalf("expected transactional catalog rejection, got %v", err)
	}
	exec("ALTER TABLE studio.sessions DROP COLUMN unexpected")
	upgradeStudio(t, db, provider, exec, reject)
	upgradeMessages(t, db, provider, exec, reject)
}

func upgradeStudio(t *testing.T, db *sql.DB, provider *goose.Provider,
	exec func(string), reject func(),
) {
	t.Helper()
	ctx := t.Context()
	exec(`
INSERT INTO studio.accounts VALUES ('writer', repeat('x',16)::bytea, repeat('y',32)::bytea);
INSERT INTO studio.assignments VALUES ('writer','articles','editor');
INSERT INTO studio.sessions VALUES (repeat('s',32)::bytea,'writer',now() + '1h');
INSERT INTO content.collections VALUES ('fr_only',true),('empty',true);
INSERT INTO content.models VALUES ('fr_only',1,true),('empty',1,true);
INSERT INTO content.fields VALUES ('fr_only','title',true);
INSERT INTO content.model_fields VALUES ('fr_only',1,'title',1,'text',true);
INSERT INTO content.records VALUES ('r_fr','fr_only');
INSERT INTO content.translations VALUES
    ('tr_fr','news','r_103','fr','{"title":"Nouvelle"}'),
    ('tr_fr_only','fr_only','r_fr','fr','{"title":"Brouillon"}');
`)
	before := studioSnapshot(t, db)
	exec("GRANT USAGE ON SCHEMA studio TO studio_api WITH GRANT OPTION")
	reject()
	exec("REVOKE GRANT OPTION FOR USAGE ON SCHEMA studio FROM studio_api")
	exec("ALTER TABLE studio.assignments SET UNLOGGED")
	reject()
	exec("ALTER TABLE studio.assignments SET LOGGED")
	exec("GRANT MAINTAIN ON content.translations TO fixture")
	reject()
	exec("REVOKE MAINTAIN ON content.translations FROM fixture")
	exec("ALTER TABLE content.translations ADD COLUMN unexpected text")
	reject()
	exec("ALTER TABLE content.translations DROP COLUMN unexpected")
	if err := check(ctx, db); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 3); err != nil {
		t.Fatal(err)
	}
	checkEditorialDefaults(t, db)
	checkEditorialGrants(exec, reject)
	if err := check(ctx, db); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 3); err != nil {
		t.Fatal(err)
	}
	if before != studioSnapshot(t, db) {
		t.Fatal("upgrade changed drafts, releases, credentials, sessions or assignments")
	}
	checkEditorialDefaults(t, db)
	var preserved bool
	err := db.QueryRowContext(ctx, `
SELECT to_regnamespace('studio') IS NOT NULL
    AND (SELECT count(*) FROM before_upgrade) = 3
    AND NOT EXISTS (
        (TABLE before_upgrade EXCEPT TABLE content.publications)
        UNION ALL
        (TABLE content.publications EXCEPT TABLE before_upgrade)
    )`).Scan(&preserved)
	if err != nil || !preserved {
		t.Fatal("upgrade must preserve all existing publications", err)
	}
}

func studioSnapshot(t *testing.T, db *sql.DB) string {
	t.Helper()
	var result string
	err := db.QueryRowContext(t.Context(), `
SELECT jsonb_build_array(
    (SELECT jsonb_agg(a ORDER BY login_name) FROM studio.accounts a),
    (SELECT jsonb_agg(s ORDER BY token_digest) FROM studio.sessions s),
    (SELECT jsonb_agg(g ORDER BY login_name, collection_key) FROM studio.assignments g),
    (SELECT jsonb_agg(r ORDER BY translation_id, publication_version) FROM content.releases r),
    (SELECT jsonb_agg(f ORDER BY translation_id, publication_version, field_key)
        FROM content.release_fields f),
    (SELECT jsonb_agg(jsonb_build_array(translation_id, collection_key, record_id,
        language_code, draft) ORDER BY translation_id) FROM content.translations)
)::text`).Scan(&result)
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func checkEditorialGrants(exec func(string), reject func()) {
	exec("GRANT UPDATE ON studio.editorial_audit TO studio_api")
	reject()
	exec("REVOKE UPDATE ON studio.editorial_audit FROM studio_api")
	exec("GRANT INSERT (occurred_at) ON studio.editorial_audit TO studio_api")
	reject()
	exec("REVOKE INSERT (occurred_at) ON studio.editorial_audit FROM studio_api")
	exec("GRANT UPDATE (created_by) ON content.records TO studio_api")
	reject()
	exec("REVOKE UPDATE (created_by) ON content.records FROM studio_api")
	exec("REVOKE UPDATE (ready_digest) ON content.translations FROM studio_api")
	reject()
	exec("GRANT UPDATE (ready_digest) ON content.translations TO studio_api")
	exec("GRANT MAINTAIN ON content.field_labels TO fixture")
	reject()
	exec("REVOKE MAINTAIN ON content.field_labels FROM fixture")
}

func checkEditorialDefaults(t *testing.T, db *sql.DB) {
	t.Helper()
	var initialized bool
	err := db.QueryRowContext(t.Context(), `
SELECT (SELECT array_agg(version_id ORDER BY id) FROM public.goose_db_version)
        = ARRAY[0,1,2,3]::bigint[]
    AND NOT EXISTS (SELECT FROM content.records WHERE revision <> 1 OR created_by IS NOT NULL)
    AND NOT EXISTS (SELECT FROM content.translations WHERE ready_digest IS NOT NULL
        OR draft_model_version IS NOT NULL OR draft_slug IS NOT NULL OR private_fields IS NOT NULL)
    AND NOT EXISTS (SELECT FROM studio.editorial_audit)
    AND (SELECT array_agg(language_code ORDER BY language_code) FROM content.locales
        WHERE collection_key = 'articles') = ARRAY['en','pl']
    AND (SELECT array_agg(language_code ORDER BY language_code) FROM content.locales
        WHERE collection_key = 'news') = ARRAY['fr','pl']
    AND (SELECT array_agg(language_code ORDER BY language_code) FROM content.locales
        WHERE collection_key = 'fr_only') = ARRAY['fr']
    AND NOT EXISTS (SELECT FROM content.locales WHERE collection_key = 'empty')
    AND (SELECT field_label FROM content.field_labels WHERE collection_key = 'articles'
        AND model_version = 1 AND field_key = 'title' AND language_code = 'pl') = 'Tytuł'
    AND (SELECT field_label FROM content.field_labels WHERE collection_key = 'articles'
        AND model_version = 1 AND field_key = 'title' AND language_code = 'ru') = 'title'
    AND NOT EXISTS (
        SELECT m.collection_key, m.model_version, m.field_key, l.language_code
        FROM content.model_fields m JOIN (
            SELECT collection_key, language_code FROM content.locales
            UNION SELECT collection_key, 'ru' FROM content.collections
        ) l USING (collection_key)
        EXCEPT SELECT collection_key, model_version, field_key, language_code
        FROM content.field_labels
    )`).Scan(&initialized)
	if err != nil || !initialized {
		t.Fatal("expected v3 legacy defaults and localized labels", err)
	}
}

func upgradeMessages(t *testing.T, db *sql.DB, provider *goose.Provider,
	exec func(string), reject func(),
) {
	t.Helper()
	ctx := t.Context()
	exec(`
UPDATE content.records SET revision=2, created_by='writer' WHERE record_id='r_101';
UPDATE content.translations SET draft_slug='nowy', draft_model_version=1
WHERE translation_id='tr_201';
INSERT INTO studio.editorial_audit (
    command_name, login_name, collection_key, record_id, languages,
    previous_revision, new_revision, model_version
) VALUES ('update','writer','articles','r_101',ARRAY['pl'],1,2,1);`)
	before := editorialSnapshot(t, db)
	exec("CREATE TABLE studio.ui_messages (unexpected text)")
	reject()
	exec("DROP TABLE studio.ui_messages")
	exec("ALTER TABLE studio.editorial_audit SET UNLOGGED")
	reject()
	exec("ALTER TABLE studio.editorial_audit SET LOGGED")

	// Drift between preflight and Goose must abort the transaction.
	exec("ALTER TABLE studio.editorial_audit ADD COLUMN unexpected text")
	reject()
	_, err := provider.UpTo(ctx, 4)
	var failure *pgconn.PgError
	if !errors.As(err, &failure) || failure.Code != "P0001" {
		t.Fatalf("expected transactional v4 catalog rejection, got %v", err)
	}
	exec("ALTER TABLE studio.editorial_audit DROP COLUMN unexpected")
	if err := Up(ctx); err != nil {
		t.Fatal(err)
	}
	if before != editorialSnapshot(t, db) {
		t.Fatal("v4 upgrade changed v3 installation data")
	}
	checkMessageGrants(exec, reject)
	exec("UPDATE studio.ui_messages SET message_text='Custom' WHERE message_key='ui.retry'")
	if err := Up(ctx); err != nil {
		t.Fatal(err)
	}
	var preserved bool
	err = db.QueryRowContext(ctx, `
SELECT (SELECT array_agg(version_id ORDER BY id) FROM public.goose_db_version)
        = ARRAY[0,1,2,3,4]::bigint[]
    AND (SELECT count(*) FROM studio.ui_messages) = 264
    AND (SELECT count(*) FROM studio.ui_messages
        WHERE message_key='ui.retry' AND message_text='Custom') = 4`).Scan(&preserved)
	if err != nil || !preserved || before != editorialSnapshot(t, db) {
		t.Fatal("repeated Up must preserve installation data and customized messages", err)
	}
}

func editorialSnapshot(t *testing.T, db *sql.DB) string {
	t.Helper()
	var result string
	err := db.QueryRowContext(t.Context(), `
SELECT jsonb_build_array(
    (SELECT jsonb_agg(r ORDER BY collection_key, record_id) FROM content.records r),
    (SELECT jsonb_agg(t ORDER BY translation_id) FROM content.translations t),
    (SELECT jsonb_agg(a ORDER BY collection_key, record_id, new_revision)
        FROM studio.editorial_audit a)
)::text`).Scan(&result)
	if err != nil {
		t.Fatal(err)
	}
	return studioSnapshot(t, db) + result
}

func checkMessageGrants(exec func(string), reject func()) {
	exec("REVOKE SELECT ON studio.ui_messages FROM studio_api")
	reject()
	exec("GRANT SELECT ON studio.ui_messages TO studio_api")
	exec("GRANT UPDATE (message_text) ON studio.ui_messages TO studio_api")
	reject()
	exec("REVOKE UPDATE (message_text) ON studio.ui_messages FROM studio_api")
	exec("GRANT MAINTAIN ON studio.ui_messages TO fixture")
	reject()
	exec("REVOKE MAINTAIN ON studio.ui_messages FROM fixture")
	exec("GRANT SELECT ON studio.ui_messages TO PUBLIC")
	reject()
	exec("REVOKE SELECT ON studio.ui_messages FROM PUBLIC")
	exec("ALTER TABLE studio.ui_messages SET UNLOGGED")
	reject()
	exec("ALTER TABLE studio.ui_messages SET LOGGED")
	exec("ALTER TABLE studio.ui_messages ADD COLUMN unexpected text")
	reject()
	exec("ALTER TABLE studio.ui_messages DROP COLUMN unexpected")
}

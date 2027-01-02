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
	db, err := sql.Open("pgx", "search_path=public")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	var disposable bool
	err = db.QueryRowContext(t.Context(), `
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

type upgradeFixture struct {
	t        *testing.T
	db       *sql.DB
	provider *goose.Provider
}

func (u upgradeFixture) exec(query string) {
	u.t.Helper()
	if _, err := u.db.ExecContext(u.t.Context(), query); err != nil {
		u.t.Fatal(err)
	}
}

func (u upgradeFixture) reject() {
	u.t.Helper()
	if err := Up(u.t.Context()); !errors.Is(err, ErrIncompatible) {
		u.t.Fatalf("expected ErrIncompatible, got %v", err)
	}
}

func (u upgradeFixture) checkedUpTo(version int64) {
	u.t.Helper()
	ctx := u.t.Context()
	if err := check(ctx, u.db); err != nil {
		u.t.Fatal(err)
	}
	if _, err := u.provider.UpTo(ctx, version); err != nil {
		u.t.Fatal(err)
	}
}

// Bypass preflight to verify that Goose itself rejects catalog drift.
func (u upgradeFixture) rejectCatalogDrift(version int64) {
	u.t.Helper()
	u.reject()
	_, err := u.provider.UpTo(u.t.Context(), version)
	var failure *pgconn.PgError
	if !errors.As(err, &failure) || failure.Code != "P0001" {
		u.t.Fatalf("expected transactional v%d catalog rejection, got %v", version, err)
	}
}

func TestUpgrade(t *testing.T) {
	db := upgradeDatabase(t)
	checkCanceledUpgrade(t)
	provider, err := goose.NewProvider(goose.DialectPostgres, db, scripts)
	if err != nil {
		t.Fatal(err)
	}
	u := upgradeFixture{t, db, provider}
	u.checkedUpTo(1)
	u.exec("GRANT SELECT ON content.translations TO studio_api")
	u.reject()
	u.exec("REVOKE SELECT ON content.translations FROM studio_api")
	u.exec("ALTER TABLE content.collections ADD COLUMN unexpected text")
	u.reject()
	u.exec("ALTER TABLE content.collections DROP COLUMN unexpected")
	u.exec("ALTER TABLE content.release_fields SET UNLOGGED")
	u.reject()
	u.exec("ALTER TABLE content.release_fields SET LOGGED")

	// A v1 preview left the seed role's temporary privileges in place.
	u.exec("GRANT USAGE ON SCHEMA content TO fixture")
	u.exec("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA content TO fixture")
	seedPreview(t)
	u.exec("CREATE TEMP TABLE before_upgrade AS TABLE content.publications")
	u.reject()
	var unchanged bool
	err = db.QueryRowContext(t.Context(), `
SELECT to_regnamespace('studio') IS NULL
    AND (SELECT array_agg(version_id ORDER BY id) FROM public.goose_db_version)
        = ARRAY[0,1]::bigint[]`).Scan(&unchanged)
	if err != nil || !unchanged {
		t.Fatal("a rejected upgrade must leave v1 in place", err)
	}
	u.exec("REVOKE SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA content FROM fixture")
	u.exec("REVOKE USAGE ON SCHEMA content FROM fixture")
	u.checkedUpTo(2)
	u.exec("ALTER TABLE studio.sessions ADD COLUMN unexpected text")
	u.rejectCatalogDrift(3)
	u.exec("ALTER TABLE studio.sessions DROP COLUMN unexpected")
	u.upgradeStudio()
	u.upgradeMessages()
}

func (u upgradeFixture) upgradeStudio() {
	u.t.Helper()
	u.exec(`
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
	before := studioSnapshot(u.t, u.db)
	u.exec("GRANT USAGE ON SCHEMA studio TO studio_api WITH GRANT OPTION")
	u.reject()
	u.exec("REVOKE GRANT OPTION FOR USAGE ON SCHEMA studio FROM studio_api")
	u.exec("ALTER TABLE studio.assignments SET UNLOGGED")
	u.reject()
	u.exec("ALTER TABLE studio.assignments SET LOGGED")
	u.exec("GRANT MAINTAIN ON content.translations TO fixture")
	u.reject()
	u.exec("REVOKE MAINTAIN ON content.translations FROM fixture")
	u.exec("ALTER TABLE content.translations ADD COLUMN unexpected text")
	u.reject()
	u.exec("ALTER TABLE content.translations DROP COLUMN unexpected")
	u.checkedUpTo(3)
	checkEditorialDefaults(u.t, u.db)
	u.checkEditorialGrants()
	u.checkedUpTo(3)
	if before != studioSnapshot(u.t, u.db) {
		u.t.Fatal("upgrade changed drafts, releases, credentials, sessions or assignments")
	}
	checkEditorialDefaults(u.t, u.db)
	var preserved bool
	err := u.db.QueryRowContext(u.t.Context(), `
SELECT to_regnamespace('studio') IS NOT NULL
    AND (SELECT count(*) FROM before_upgrade) = 3
    AND NOT EXISTS (
        (TABLE before_upgrade EXCEPT TABLE content.publications)
        UNION ALL
        (TABLE content.publications EXCEPT TABLE before_upgrade)
    )`).Scan(&preserved)
	if err != nil || !preserved {
		u.t.Fatal("upgrade must preserve all existing publications", err)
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

func (u upgradeFixture) checkEditorialGrants() {
	u.t.Helper()
	u.exec("GRANT UPDATE ON studio.editorial_audit TO studio_api")
	u.reject()
	u.exec("REVOKE UPDATE ON studio.editorial_audit FROM studio_api")
	u.exec("GRANT INSERT (occurred_at) ON studio.editorial_audit TO studio_api")
	u.reject()
	u.exec("REVOKE INSERT (occurred_at) ON studio.editorial_audit FROM studio_api")
	u.exec("GRANT UPDATE (created_by) ON content.records TO studio_api")
	u.reject()
	u.exec("REVOKE UPDATE (created_by) ON content.records FROM studio_api")
	u.exec("REVOKE UPDATE (ready_digest) ON content.translations FROM studio_api")
	u.reject()
	u.exec("GRANT UPDATE (ready_digest) ON content.translations TO studio_api")
	u.exec("GRANT MAINTAIN ON content.field_labels TO fixture")
	u.reject()
	u.exec("REVOKE MAINTAIN ON content.field_labels FROM fixture")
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

func (u upgradeFixture) upgradeMessages() {
	u.t.Helper()
	u.exec(`
UPDATE content.records SET revision=2, created_by='writer' WHERE record_id='r_101';
UPDATE content.translations SET draft_slug='nowy', draft_model_version=1
WHERE translation_id='tr_201';
INSERT INTO studio.editorial_audit (
    command_name, login_name, collection_key, record_id, languages,
    previous_revision, new_revision, model_version
) VALUES ('update','writer','articles','r_101',ARRAY['pl'],1,2,1);`)
	before := editorialSnapshot(u.t, u.db)
	u.exec("CREATE TABLE studio.ui_messages (unexpected text)")
	u.reject()
	u.exec("DROP TABLE studio.ui_messages")
	u.exec("ALTER TABLE studio.editorial_audit SET UNLOGGED")
	u.reject()
	u.exec("ALTER TABLE studio.editorial_audit SET LOGGED")

	// Drift between preflight and Goose must abort the transaction.
	u.exec("ALTER TABLE studio.editorial_audit ADD COLUMN unexpected text")
	u.rejectCatalogDrift(4)
	u.exec("ALTER TABLE studio.editorial_audit DROP COLUMN unexpected")
	if err := Up(u.t.Context()); err != nil {
		u.t.Fatal(err)
	}
	if before != editorialSnapshot(u.t, u.db) {
		u.t.Fatal("v4 upgrade changed v3 installation data")
	}
	u.checkMessageGrants()
	u.exec("UPDATE studio.ui_messages SET message_text='Custom' WHERE message_key='ui.retry'")
	if err := Up(u.t.Context()); err != nil {
		u.t.Fatal(err)
	}
	var preserved bool
	err := u.db.QueryRowContext(u.t.Context(), `
SELECT (SELECT array_agg(version_id ORDER BY id) FROM public.goose_db_version)
        = ARRAY[0,1,2,3,4]::bigint[]
    AND (SELECT count(*) FROM studio.ui_messages) = 264
    AND (SELECT count(*) FROM studio.ui_messages
        WHERE message_key='ui.retry' AND message_text='Custom') = 4`).Scan(&preserved)
	if err != nil || !preserved || before != editorialSnapshot(u.t, u.db) {
		u.t.Fatal("repeated Up must preserve installation data and customized messages", err)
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

func (u upgradeFixture) checkMessageGrants() {
	u.t.Helper()
	u.exec("REVOKE SELECT ON studio.ui_messages FROM studio_api")
	u.reject()
	u.exec("GRANT SELECT ON studio.ui_messages TO studio_api")
	u.exec("GRANT UPDATE (message_text) ON studio.ui_messages TO studio_api")
	u.reject()
	u.exec("REVOKE UPDATE (message_text) ON studio.ui_messages FROM studio_api")
	u.exec("GRANT MAINTAIN ON studio.ui_messages TO fixture")
	u.reject()
	u.exec("REVOKE MAINTAIN ON studio.ui_messages FROM fixture")
	u.exec("GRANT SELECT ON studio.ui_messages TO PUBLIC")
	u.reject()
	u.exec("REVOKE SELECT ON studio.ui_messages FROM PUBLIC")
	u.exec("ALTER TABLE studio.ui_messages SET UNLOGGED")
	u.reject()
	u.exec("ALTER TABLE studio.ui_messages SET LOGGED")
	u.exec("ALTER TABLE studio.ui_messages ADD COLUMN unexpected text")
	u.reject()
	u.exec("ALTER TABLE studio.ui_messages DROP COLUMN unexpected")
}

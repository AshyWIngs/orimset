package migrations

import (
	"database/sql"
	"errors"
	"os"
	"testing"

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

func TestUpgrade(t *testing.T) {
	db := upgradeDatabase(t)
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
	if err = Up(ctx); err != nil {
		t.Fatal(err)
	}
	exec("GRANT USAGE ON SCHEMA studio TO studio_api WITH GRANT OPTION")
	reject()
	exec("REVOKE GRANT OPTION FOR USAGE ON SCHEMA studio FROM studio_api")
	exec("ALTER TABLE studio.assignments SET UNLOGGED")
	reject()
	exec("ALTER TABLE studio.assignments SET LOGGED")
	if err = Up(ctx); err != nil {
		t.Fatal(err)
	}
	var preserved bool
	err = db.QueryRowContext(ctx, `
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

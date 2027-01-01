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
	seed, err := os.ReadFile("../testdata/seed.sql")
	if err != nil {
		t.Fatal(err)
	}
	exec := func(query string) {
		t.Helper()
		if _, err := db.ExecContext(ctx, query); err != nil {
			t.Fatal(err)
		}
	}
	exec(string(seed))
	exec("CREATE TEMP TABLE before_upgrade AS TABLE content.publications")
	exec("GRANT SELECT ON content.translations TO studio_api")
	if !errors.Is(Up(ctx), ErrIncompatible) {
		t.Fatal("accepted a Studio role with private content access")
	}
	exec("REVOKE SELECT ON content.translations FROM studio_api")
	exec("ALTER TABLE content.collections ADD COLUMN unexpected text")
	if !errors.Is(Up(ctx), ErrIncompatible) {
		t.Fatal("accepted content schema drift")
	}
	exec("ALTER TABLE content.collections DROP COLUMN unexpected")
	if err = Up(ctx); err != nil {
		t.Fatal(err)
	}
	exec("GRANT USAGE ON SCHEMA studio TO studio_api WITH GRANT OPTION")
	if !errors.Is(Up(ctx), ErrIncompatible) {
		t.Fatal("accepted a Studio role able to delegate schema access")
	}
	exec("REVOKE GRANT OPTION FOR USAGE ON SCHEMA studio FROM studio_api")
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

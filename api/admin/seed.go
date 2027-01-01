package admin

import (
	"context"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"

	"github.com/jackc/pgx/v5"
)

// Seed inserts test employees only into the disposable local verification database.
func Seed(ctx context.Context) error {
	cfg, err := pgx.ParseConfig("")
	if err != nil || cfg.User != "fixture" || cfg.Database != "publications" ||
		!filepath.IsAbs(cfg.Host) || len(cfg.Fallbacks) != 0 {
		return errors.New("expected the local fixture database")
	}
	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close(ctx) }()
	var local bool
	err = conn.QueryRow(ctx, `
SELECT current_database()='publications' AND current_user='fixture'
    AND inet_server_addr() IS NULL AND NOT EXISTS (SELECT FROM studio.accounts)`).Scan(&local)
	if err != nil || !local {
		return errors.New("expected an empty local fixture")
	}
	return pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
		if err := createAccounts(ctx, tx); err != nil {
			return err
		}
		return seedEditorialModel(ctx, tx)
	})
}

func createAccounts(ctx context.Context, tx pgx.Tx) error {
	for role, key := range map[string]string{
		editor: "STUDIO_EDITOR_PASSWORD", publisher: "STUDIO_PUBLISHER_PASSWORD",
	} {
		password := os.Getenv(key)
		if len(password) < 16 || len(password) > 256 {
			return errors.New("invalid Studio fixture password")
		}
		salt := make([]byte, 16)
		rand.Read(salt)
		hash, err := verifier(password, salt)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
WITH account AS (
    INSERT INTO studio.accounts (login_name,password_salt,password_digest)
    VALUES ($1,$2,$3) RETURNING login_name
)
INSERT INTO studio.assignments (login_name,collection_key,role_key)
SELECT login_name,'articles',login_name FROM account`, role, salt, hash)
		if err != nil {
			return err
		}
	}
	return nil
}

// Load Studio-only fixture data in the same transaction as the staff accounts.
// The public preview and the version 1 upgrade fixture use only the content seed.
func seedEditorialModel(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `
INSERT INTO content.locales (collection_key,language_code)
SELECT collection_key,locale FROM content.collections
CROSS JOIN (VALUES ('pl'),('en')) AS languages(locale)`)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
WITH labels (field_key,ru,pl,en) AS (VALUES
    ('title','Заголовок','Tytuł','Title'),
    ('summary','Краткое описание','Opis','Summary'),
    ('body','Текст','Treść','Body'),
    ('internal_key','Внутренняя заметка','Notatka wewnętrzna','Internal note'),
    ('illustration','Иллюстрация','Obraz','Illustration')
)
INSERT INTO content.field_labels (
    collection_key,model_version,field_key,language_code,field_label
)
SELECT m.collection_key,m.model_version,m.field_key,l.locale,l.label
FROM content.model_fields m JOIN labels f USING (field_key)
CROSS JOIN LATERAL (VALUES ('ru',f.ru),('pl',f.pl),('en',f.en)) AS l(locale,label)`)
	return err
}

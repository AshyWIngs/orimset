package migrations

import (
	"context"
	"database/sql"
	"embed"
	"errors"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

//go:embed *.sql
var scripts embed.FS

// Require a dedicated database and reject a pre-existing content schema
// without matching migration history before Goose creates its metadata.
const preflight = `
SELECT to_regnamespace('content') IS NOT NULL,
    current_user = 'content_owner'
    AND (SELECT datdba FROM pg_database WHERE datname = current_database()) = current_user::regrole
    AND NOT EXISTS (
        SELECT FROM pg_default_acl WHERE defaclrole = current_user::regrole
    )
    AND NOT has_schema_privilege('content_reader', 'public', 'CREATE')
    AND NOT has_database_privilege('content_reader', current_database(), 'CREATE,TEMP')
    AND NOT EXISTS (
        SELECT FROM pg_roles WHERE rolname = 'content_reader'
            AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    )
    AND NOT EXISTS (
        SELECT FROM pg_auth_members WHERE member = 'content_reader'::regrole
    )
    AND (to_regnamespace('content') IS NULL)
        = (to_regclass('public.goose_db_version') IS NULL)
    AND NOT EXISTS (
        SELECT FROM pg_namespace WHERE nspname = 'content'
            AND (nspowner <> current_user::regrole
                OR has_schema_privilege('content_reader', oid, 'CREATE')
                OR NOT has_schema_privilege('content_reader', oid, 'USAGE'))
    )
    AND NOT EXISTS (
        SELECT FROM pg_class
        WHERE relnamespace IN (to_regnamespace('content'), 'public'::regnamespace)
            AND (relowner <> current_user::regrole
                OR (relnamespace = 'public'::regnamespace
                    AND relname NOT IN ('goose_db_version', 'goose_db_version_id_seq',
                                        'goose_db_version_pkey'))
                OR (relkind IN ('r','v') AND (
                    has_table_privilege('content_reader', oid,
                        'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                    OR has_any_column_privilege('content_reader', oid, 'INSERT,UPDATE,REFERENCES')
                    OR (relname <> 'publications'
                        AND has_any_column_privilege('content_reader', oid, 'SELECT'))
                    OR has_table_privilege('content_reader', oid, 'SELECT')
                        <> (relname = 'publications' AND relnamespace = to_regnamespace('content'))
                )))
    )`

const installedSchema = `
SELECT (SELECT array_agg(version_id ORDER BY id) FROM public.goose_db_version
        WHERE is_applied) = ARRAY[0,1]::bigint[]
    AND (SELECT count(*) FROM public.goose_db_version) = 2
    AND (SELECT array_agg(relname::text ORDER BY relname::text COLLATE "C")
         FROM pg_class WHERE relnamespace = 'content'::regnamespace AND relkind <> 'i')
        = ARRAY['collections','fields','model_fields','models','publications','records',
                'release_fields','releases','translations']`

func check(ctx context.Context, db *sql.DB) error {
	var installed, compatible bool
	if err := db.QueryRowContext(ctx, preflight).Scan(&installed, &compatible); err != nil {
		return err
	}
	if installed && compatible {
		if err := db.QueryRowContext(ctx, installedSchema).Scan(&compatible); err != nil {
			return err
		}
	}
	if !compatible {
		return errors.New("incompatible database or role privileges")
	}
	return nil
}

func Up(ctx context.Context) error {
	db, err := sql.Open("pgx", "search_path=public")
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()

	if err = check(ctx, db); err != nil {
		return err
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, db, scripts)
	if err != nil {
		return err
	}
	_, err = provider.Up(ctx)
	return err
}

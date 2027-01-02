package migrations

import (
	"context"
	"database/sql"
	"embed"
	"errors"

	_ "github.com/jackc/pgx/v5/stdlib" // Register the pgx driver for Goose via database/sql.
	"github.com/pressly/goose/v3"
)

//go:embed *.sql
var scripts embed.FS

// Require a dedicated database and reject a pre-existing content schema
// without matching migration history before Goose creates its metadata.
const preflight = `
WITH runtime AS (
    SELECT oid, rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole,
           rolreplication, rolbypassrls
    FROM pg_roles WHERE rolname IN ('content_reader', 'studio_api')
), objects AS (
    SELECT c.oid, c.relname, c.relowner, c.relacl, c.relpersistence, n.nspname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public','content','studio')
), installed AS (
    SELECT CASE
        WHEN to_regclass('studio.ui_messages') IS NOT NULL THEN 4
        WHEN to_regclass('studio.editorial_audit') IS NOT NULL THEN 3
        WHEN to_regnamespace('studio') IS NOT NULL THEN 2
        WHEN to_regnamespace('content') IS NOT NULL THEN 1
        ELSE 0
    END AS version
), grants AS (
    SELECT o.nspname, o.relname, NULL::text, a.grantee::regrole::text,
           a.privilege_type, a.is_grantable
    FROM objects o CROSS JOIN LATERAL aclexplode(o.relacl) a
    WHERE a.grantee <> o.relowner
    UNION ALL
    SELECT o.nspname, o.relname, c.attname, a.grantee::regrole::text,
           a.privilege_type, a.is_grantable
    FROM objects o JOIN pg_attribute c ON c.attrelid = o.oid
    CROSS JOIN LATERAL aclexplode(c.attacl) a
    WHERE a.grantee <> o.relowner
), expected AS (
    SELECT schema_name, relation_name, column_name, role_name, privilege_type, false
    FROM (VALUES
        (1, 'content', 'publications', NULL, 'content_reader', 'SELECT'),
        (2, 'studio', 'accounts', NULL, 'studio_api', 'SELECT'),
        (2, 'studio', 'assignments', NULL, 'studio_api', 'SELECT'),
        (2, 'studio', 'sessions', NULL, 'studio_api', 'SELECT'),
        (2, 'studio', 'sessions', NULL, 'studio_api', 'INSERT'),
        (2, 'studio', 'sessions', NULL, 'studio_api', 'DELETE'),
        (3, 'studio', 'editorial_audit', 'command_name', 'studio_api', 'INSERT'),
        (3, 'studio', 'editorial_audit', 'login_name', 'studio_api', 'INSERT'),
        (3, 'studio', 'editorial_audit', 'collection_key', 'studio_api', 'INSERT'),
        (3, 'studio', 'editorial_audit', 'record_id', 'studio_api', 'INSERT'),
        (3, 'studio', 'editorial_audit', 'languages', 'studio_api', 'INSERT'),
        (3, 'studio', 'editorial_audit', 'previous_revision', 'studio_api', 'INSERT'),
        (3, 'studio', 'editorial_audit', 'new_revision', 'studio_api', 'INSERT'),
        (3, 'studio', 'editorial_audit', 'model_version', 'studio_api', 'INSERT'),
        (3, 'studio', 'editorial_audit', 'publication_version', 'studio_api', 'INSERT'),
        (3, 'content', 'collections', NULL, 'studio_api', 'SELECT'),
        (3, 'content', 'models', NULL, 'studio_api', 'SELECT'),
        (3, 'content', 'fields', NULL, 'studio_api', 'SELECT'),
        (3, 'content', 'model_fields', NULL, 'studio_api', 'SELECT'),
        (3, 'content', 'field_labels', NULL, 'studio_api', 'SELECT'),
        (3, 'content', 'locales', NULL, 'studio_api', 'SELECT'),
        (3, 'content', 'records', NULL, 'studio_api', 'SELECT'),
        (3, 'content', 'records', NULL, 'studio_api', 'INSERT'),
        (3, 'content', 'records', 'revision', 'studio_api', 'UPDATE'),
        (3, 'content', 'translations', NULL, 'studio_api', 'SELECT'),
        (3, 'content', 'translations', NULL, 'studio_api', 'INSERT'),
        (3, 'content', 'translations', 'draft', 'studio_api', 'UPDATE'),
        (3, 'content', 'translations', 'draft_slug', 'studio_api', 'UPDATE'),
        (3, 'content', 'translations', 'draft_model_version', 'studio_api', 'UPDATE'),
        (3, 'content', 'translations', 'ready_digest', 'studio_api', 'UPDATE'),
        (3, 'content', 'translations', 'private_fields', 'studio_api', 'UPDATE'),
        (3, 'content', 'releases', NULL, 'studio_api', 'SELECT'),
        (3, 'content', 'releases', NULL, 'studio_api', 'INSERT'),
        (3, 'content', 'releases', 'is_live', 'studio_api', 'UPDATE'),
        (3, 'content', 'release_fields', NULL, 'studio_api', 'SELECT'),
        (3, 'content', 'release_fields', NULL, 'studio_api', 'INSERT'),
        (4, 'studio', 'ui_messages', NULL, 'studio_api', 'SELECT')
    ) privileges(since, schema_name, relation_name, column_name, role_name, privilege_type)
    WHERE since <= (SELECT version FROM installed)
)
SELECT version,
    current_user = 'content_owner'
    AND (SELECT datdba FROM pg_database WHERE datname = current_database()) = current_user::regrole
    AND NOT EXISTS (
        SELECT FROM pg_default_acl WHERE defaclrole = current_user::regrole
    )
    AND (SELECT count(*) FROM runtime) = 2
    AND NOT EXISTS (
        SELECT FROM runtime r
        WHERE NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole
            OR rolreplication OR rolbypassrls
            OR has_schema_privilege(r.oid, 'public', 'CREATE')
            OR NOT has_database_privilege(r.oid, current_database(), 'CONNECT')
            OR has_database_privilege(r.oid, current_database(), 'CREATE,TEMP')
            OR has_database_privilege(r.oid, current_database(), 'CONNECT WITH GRANT OPTION')
            OR EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid OR roleid = r.oid)
    )
    AND (to_regnamespace('content') IS NULL)
        = (to_regclass('public.goose_db_version') IS NULL)
    AND (to_regnamespace('content') IS NOT NULL OR to_regnamespace('studio') IS NULL)
    -- Table row types and their arrays depend on the relation, not directly
    -- on its namespace. Only relations and view rules are expected here.
    AND NOT EXISTS (
        SELECT FROM pg_depend d JOIN pg_namespace n ON n.oid = d.refobjid
        WHERE d.refclassid = 'pg_namespace'::regclass
            AND n.nspname IN ('public','content','studio')
            AND d.classid NOT IN ('pg_class'::regclass,'pg_rewrite'::regclass)
    )
    AND NOT EXISTS (
        SELECT FROM pg_trigger t JOIN objects o ON o.oid = t.tgrelid WHERE NOT t.tgisinternal
    )
    AND NOT EXISTS (SELECT FROM pg_policy p JOIN objects o ON o.oid = p.polrelid)
    AND NOT EXISTS (
        SELECT FROM pg_rewrite r JOIN objects o ON o.oid = r.ev_class WHERE r.rulename <> '_RETURN'
    )
    AND NOT EXISTS (
        SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
        WHERE n.nspname IN ('content','studio') AND a.grantee <> n.nspowner
            AND a.grantee NOT IN (SELECT oid FROM runtime)
    )
    AND NOT EXISTS (
        SELECT FROM pg_namespace n CROSS JOIN runtime r
        WHERE n.nspname IN ('content','studio')
            AND (n.nspowner <> current_user::regrole
                OR has_schema_privilege(r.oid, n.oid, 'CREATE,USAGE WITH GRANT OPTION')
                OR has_schema_privilege(r.oid, n.oid, 'USAGE')
                    <> (CASE WHEN n.nspname = 'content'
                        THEN r.rolname = 'content_reader' OR version >= 3
                        ELSE r.rolname = 'studio_api' END))
    )
    AND NOT EXISTS (
        SELECT FROM objects
        WHERE relowner <> current_user::regrole
            OR relpersistence <> 'p'
            OR (nspname = 'public' AND (
                to_regnamespace('content') IS NULL
                OR (relname NOT IN ('goose_db_version', 'goose_db_version_id_seq',
                        'goose_db_version_pkey', 'content_baseline', 'content_catalog')
                    AND (to_regnamespace('studio') IS NULL
                        OR relname NOT IN ('studio_baseline', 'studio_catalog')))))
    )
    AND NOT EXISTS (
        (TABLE grants EXCEPT ALL TABLE expected)
        UNION ALL
        (TABLE expected EXCEPT ALL TABLE grants)
    )
FROM installed`

const installedSchema = `
SELECT (SELECT array_agg(version_id ORDER BY id) FROM public.goose_db_version)
        = ARRAY(SELECT generate_series(0, $1::bigint))
    AND NOT EXISTS (SELECT FROM public.goose_db_version WHERE is_applied IS NOT TRUE)
    AND (SELECT count(*) FROM public.content_baseline) > 0
    AND NOT EXISTS (
        (TABLE public.content_catalog EXCEPT ALL TABLE public.content_baseline)
        UNION ALL
        (TABLE public.content_baseline EXCEPT ALL TABLE public.content_catalog)
    )`

const installedStudio = `
SELECT (SELECT count(*) FROM public.studio_baseline) > 0
    AND NOT EXISTS (
        (TABLE public.studio_catalog EXCEPT ALL TABLE public.studio_baseline)
        UNION ALL
        (TABLE public.studio_baseline EXCEPT ALL TABLE public.studio_catalog)
    )`

var ErrIncompatible = errors.New("incompatible database or role privileges")

func check(ctx context.Context, db *sql.DB) error {
	var version int
	var compatible bool
	pre := db.QueryRowContext(ctx, preflight)
	if err := pre.Scan(&version, &compatible); err != nil {
		return err
	}
	if version >= 1 && compatible {
		if err := db.QueryRowContext(ctx, installedSchema, version).Scan(&compatible); err != nil {
			return err
		}
	}
	if version >= 2 && compatible {
		if err := db.QueryRowContext(ctx, installedStudio).Scan(&compatible); err != nil {
			return err
		}
	}
	if !compatible {
		return ErrIncompatible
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
	if _, err = provider.Up(ctx); err != nil {
		return err
	}
	return check(ctx, db)
}

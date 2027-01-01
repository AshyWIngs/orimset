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
), grants AS (
    SELECT o.nspname, o.relname, a.grantee::regrole::text, a.privilege_type, a.is_grantable
    FROM objects o CROSS JOIN LATERAL aclexplode(o.relacl) a
    WHERE a.grantee <> o.relowner
), expected AS (
    SELECT * FROM (VALUES
        ('content', 'publications', 'content_reader', 'SELECT', false),
        ('studio', 'accounts', 'studio_api', 'SELECT', false),
        ('studio', 'assignments', 'studio_api', 'SELECT', false),
        ('studio', 'sessions', 'studio_api', 'SELECT', false),
        ('studio', 'sessions', 'studio_api', 'INSERT', false),
        ('studio', 'sessions', 'studio_api', 'DELETE', false)
    ) privileges(schema_name, relation_name, role_name, privilege_type, grantable)
    WHERE to_regnamespace(schema_name) IS NOT NULL
)
SELECT to_regnamespace('content') IS NOT NULL, to_regnamespace('studio') IS NOT NULL,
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
                    <> ((n.nspname = 'content') = (r.rolname = 'content_reader')))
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
        SELECT FROM objects o JOIN pg_attribute a ON a.attrelid = o.oid
        CROSS JOIN LATERAL aclexplode(a.attacl) acl
        WHERE acl.grantee <> o.relowner
    )
    AND NOT EXISTS (
        (TABLE grants EXCEPT TABLE expected)
        UNION ALL
        (TABLE expected EXCEPT TABLE grants)
    )`

const installedSchema = `
SELECT (SELECT array_agg(version_id ORDER BY id) FROM public.goose_db_version)
        = CASE WHEN $1 THEN ARRAY[0,1,2]::bigint[] ELSE ARRAY[0,1]::bigint[] END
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
	var installed, studio, compatible bool
	pre := db.QueryRowContext(ctx, preflight)
	if err := pre.Scan(&installed, &studio, &compatible); err != nil {
		return err
	}
	if installed && compatible {
		if err := db.QueryRowContext(ctx, installedSchema, studio).Scan(&compatible); err != nil {
			return err
		}
	}
	if studio && compatible {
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

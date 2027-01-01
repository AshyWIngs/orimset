-- +goose Up
CREATE SCHEMA studio;

CREATE TABLE studio.accounts (
    login_name text CONSTRAINT account_identity PRIMARY KEY,
    password_salt bytea NOT NULL,
    password_digest bytea NOT NULL,
    CONSTRAINT valid_login CHECK (login_name ~ '^[a-z][a-z0-9._-]{0,63}$'),
    CONSTRAINT salt_size CHECK (octet_length(password_salt) = 16),
    CONSTRAINT digest_size CHECK (octet_length(password_digest) = 32)
);

COMMENT ON TABLE studio.accounts IS
'One employee credential in this installation.';
COMMENT ON COLUMN studio.accounts.password_salt IS
'Independent random salt for this credential.';
COMMENT ON COLUMN studio.accounts.password_digest IS
'PBKDF2-HMAC-SHA256 verifier with 600000 iterations.';

CREATE TABLE studio.assignments (
    login_name text,
    collection_key text,
    role_key text NOT NULL,
    CONSTRAINT one_role_per_collection PRIMARY KEY (login_name, collection_key),
    CONSTRAINT assigned_employee FOREIGN KEY (login_name)
    REFERENCES studio.accounts,
    CONSTRAINT assigned_collection FOREIGN KEY (collection_key)
    REFERENCES content.collections,
    CONSTRAINT known_role CHECK (role_key IN ('editor', 'publisher'))
);

CREATE INDEX assigned_collection_key ON studio.assignments (collection_key);

COMMENT ON TABLE studio.assignments IS
'Current role of one employee for one collection. Absence denies access.';

CREATE TABLE studio.sessions (
    token_digest bytea CONSTRAINT session_identity PRIMARY KEY,
    login_name text NOT NULL,
    expires_at timestamptz NOT NULL,
    CONSTRAINT session_employee FOREIGN KEY (login_name)
    REFERENCES studio.accounts,
    CONSTRAINT token_size CHECK (octet_length(token_digest) = 32),
    CONSTRAINT finite_expiry CHECK (isfinite(expires_at))
);

CREATE INDEX session_account ON studio.sessions (login_name);
CREATE INDEX session_expiry ON studio.sessions (expires_at);

COMMENT ON TABLE studio.sessions IS
'One signed-in device. Deleting the row immediately revokes the session.';
COMMENT ON COLUMN studio.sessions.token_digest IS
'SHA-256 of the random session cookie. The cookie itself is never stored.';
COMMENT ON COLUMN studio.sessions.expires_at IS
'Exclusive expiry, eight hours after authentication. No sliding renewal.';

GRANT USAGE ON SCHEMA studio TO studio_api;
GRANT SELECT ON studio.accounts, studio.assignments TO studio_api;
GRANT SELECT, INSERT, DELETE ON studio.sessions TO studio_api;

CREATE VIEW public.studio_catalog AS
SELECT
    c.relname AS relation_name,
    c.relkind AS relation_kind,
    c.reloptions AS relation_options,
    c.relrowsecurity AS row_security,
    i.indisvalid AS index_valid,
    obj_description(c.oid, 'pg_class') AS description,
    pg_get_indexdef(i.indexrelid) AS index_definition,
    (
        SELECT
            jsonb_agg(
                jsonb_build_array(
                    a.attname, format_type(a.atttypid, a.atttypmod),
                    a.attnotnull, a.attidentity, a.attgenerated,
                    pg_get_expr(d.adbin, d.adrelid),
                    col_description(c.oid, a.attnum)
                ) ORDER BY a.attnum
            )
        FROM pg_attribute AS a
        LEFT JOIN pg_attrdef AS d
            ON a.attrelid = d.adrelid AND a.attnum = d.adnum
        WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    ) AS column_definitions,
    (
        SELECT
            jsonb_agg(
                jsonb_build_array(
                    k.conname, pg_get_constraintdef(k.oid), k.convalidated
                ) ORDER BY k.conname
            )
        FROM pg_constraint AS k
        WHERE k.conrelid = c.oid
    ) AS constraint_definitions
FROM pg_class AS c
LEFT JOIN pg_index AS i ON c.oid = i.indexrelid
WHERE c.relnamespace = 'studio'::regnamespace;

CREATE TABLE public.studio_baseline AS
TABLE public.studio_catalog;

COMMENT ON VIEW public.studio_catalog IS
'Current Studio relations, including indexes, constraints and comments.';
COMMENT ON TABLE public.studio_baseline IS
'Studio definitions at migration time for subsequent drift checks.';

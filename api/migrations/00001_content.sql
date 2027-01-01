-- +goose Up
CREATE SCHEMA content;

CREATE TABLE content.collections (
    collection_key text PRIMARY KEY CHECK (
        collection_key ~ '^[^/]+$' AND collection_key NOT IN ('.', '..')
    ),
    is_public boolean NOT NULL DEFAULT false
);

COMMENT ON TABLE content.collections IS
'One address space for published translations in this installation.';

CREATE TABLE content.models (
    collection_key text REFERENCES content.collections,
    model_version bigint CHECK (model_version BETWEEN 1 AND 9007199254740991),
    is_current boolean NOT NULL DEFAULT false,
    PRIMARY KEY (collection_key, model_version)
);

CREATE UNIQUE INDEX one_current_model ON content.models (collection_key)
WHERE is_current;

COMMENT ON TABLE content.models IS 'One revision of a collection model.';
COMMENT ON COLUMN content.models.is_current IS
'Default revision for editing. Released data keeps its original revision.';

CREATE TABLE content.fields (
    collection_key text REFERENCES content.collections,
    field_key text CHECK (length(btrim(field_key)) > 0),
    is_public boolean NOT NULL DEFAULT false,
    PRIMARY KEY (collection_key, field_key)
);

COMMENT ON TABLE content.fields IS
'Stable field identity and current access policy across all revisions.';

CREATE TABLE content.model_fields (
    collection_key text,
    model_version bigint,
    field_key text,
    ordinal integer NOT NULL CHECK (ordinal > 0),
    field_type text NOT NULL CHECK (length(btrim(field_type)) > 0),
    is_required boolean NOT NULL,
    PRIMARY KEY (collection_key, model_version, field_key),
    UNIQUE (collection_key, model_version, ordinal),
    UNIQUE (collection_key, model_version, field_key, field_type, is_required),
    FOREIGN KEY (collection_key, model_version) REFERENCES content.models,
    FOREIGN KEY (collection_key, field_key) REFERENCES content.fields
);

COMMENT ON TABLE content.model_fields IS
'One ordered field definition in a particular collection model.';

CREATE TABLE content.records (
    record_id text PRIMARY KEY CHECK (length(btrim(record_id)) > 0),
    collection_key text NOT NULL REFERENCES content.collections,
    UNIQUE (collection_key, record_id)
);

COMMENT ON TABLE content.records IS
'One record shared by all translations in its collection.';

CREATE TABLE content.translations (
    translation_id text PRIMARY KEY CHECK (length(btrim(translation_id)) > 0),
    collection_key text NOT NULL,
    record_id text NOT NULL,
    language_code text NOT NULL CHECK (
        language_code COLLATE "C" ~ '^[a-z]{2,3}$'
    ),
    draft jsonb,
    UNIQUE (record_id, language_code),
    UNIQUE (collection_key, translation_id, language_code),
    FOREIGN KEY (collection_key, record_id)
    REFERENCES content.records (collection_key, record_id)
);

COMMENT ON TABLE content.translations IS 'One language of a record.';
COMMENT ON COLUMN content.translations.draft IS
'Unpublished edits only. NULL when there are no pending changes.';

CREATE TABLE content.releases (
    collection_key text NOT NULL,
    translation_id text,
    publication_version bigint,
    language_code text NOT NULL,
    model_version bigint NOT NULL,
    slug text NOT NULL CHECK (slug ~ '^[^/]+$' AND slug NOT IN ('.', '..')),
    is_live boolean NOT NULL DEFAULT false,
    PRIMARY KEY (translation_id, publication_version),
    CHECK (publication_version BETWEEN 1 AND 9007199254740991),
    UNIQUE (collection_key, translation_id, publication_version, model_version),
    FOREIGN KEY (collection_key, translation_id, language_code)
    REFERENCES content.translations (
        collection_key, translation_id, language_code
    ),
    FOREIGN KEY (collection_key, model_version) REFERENCES content.models
);

CREATE UNIQUE INDEX one_live_address
ON content.releases (collection_key, language_code, slug) WHERE is_live;

CREATE UNIQUE INDEX one_live_translation
ON content.releases (translation_id) WHERE is_live;

COMMENT ON TABLE content.releases IS
'One version of one translation, including its published address.';
COMMENT ON COLUMN content.releases.is_live IS
'Only a live release can be read. Withdrawal preserves other translations.';

CREATE TABLE content.release_fields (
    collection_key text NOT NULL,
    translation_id text,
    publication_version bigint,
    model_version bigint NOT NULL,
    field_key text,
    field_type text NOT NULL,
    is_required boolean NOT NULL,
    field_label text NOT NULL CHECK (length(btrim(field_label)) > 0),
    field_value jsonb NOT NULL,
    PRIMARY KEY (translation_id, publication_version, field_key),
    FOREIGN KEY (
        collection_key, translation_id, publication_version, model_version
    ) REFERENCES content.releases (
        collection_key, translation_id, publication_version, model_version
    ),
    FOREIGN KEY (
        collection_key, model_version, field_key, field_type, is_required
    ) REFERENCES content.model_fields (
        collection_key, model_version, field_key, field_type, is_required
    ),
    CHECK (NOT is_required OR field_value <> 'null'::jsonb),
    CHECK (
        field_type <> 'text'
        OR field_value = 'null'::jsonb
        OR (
            jsonb_typeof(field_value) = 'string'
            AND length(btrim(field_value #>> '{}')) > 0
        )
    )
);

COMMENT ON TABLE content.release_fields IS
'One localized label and value frozen with a released translation.';
COMMENT ON COLUMN content.release_fields.field_value IS
'An empty optional value is JSON null. SQL NULL is never valid.';

CREATE VIEW content.publications WITH (security_barrier = true) AS
SELECT
    r.collection_key,
    r.slug,
    t.record_id,
    r.translation_id,
    r.language_code,
    r.model_version,
    r.publication_version,
    coalesce(visible.items, '[]'::jsonb) AS public_fields
FROM content.releases AS r
INNER JOIN content.collections AS c ON r.collection_key = c.collection_key
INNER JOIN content.translations AS t ON r.translation_id = t.translation_id
LEFT JOIN LATERAL (
    SELECT
        jsonb_agg(
            jsonb_build_object(
                'key', v.field_key, 'type', v.field_type,
                'label', v.field_label, 'value', v.field_value
            ) ORDER BY m.ordinal
        ) AS items
    FROM content.release_fields AS v
    INNER JOIN content.fields AS f
        ON v.collection_key = f.collection_key AND v.field_key = f.field_key
    INNER JOIN content.model_fields AS m
        ON
            v.collection_key = m.collection_key
            AND v.model_version = m.model_version
            AND v.field_key = m.field_key
    WHERE
        f.is_public
        AND v.translation_id = r.translation_id
        AND v.publication_version = r.publication_version
) AS visible ON true
WHERE
    c.is_public AND r.is_live
    AND NOT EXISTS (
        SELECT 1 FROM content.model_fields AS required_field
        WHERE
            required_field.collection_key = r.collection_key
            AND required_field.model_version = r.model_version
            AND required_field.is_required
            AND NOT EXISTS (
                SELECT 1 FROM content.release_fields AS supplied
                WHERE
                    supplied.translation_id = r.translation_id
                    AND supplied.publication_version = r.publication_version
                    AND supplied.field_key = required_field.field_key
            )
    );

COMMENT ON VIEW content.publications IS
'One complete live publication, projected under the current access policy.';

GRANT USAGE ON SCHEMA content TO content_reader;
GRANT SELECT ON content.publications TO content_reader;

-- Capture the installed definitions transactionally. Compare against the same
-- server's catalog on subsequent runs, without depending on generated OIDs.
CREATE VIEW public.content_catalog AS
SELECT
    c.relname AS object_name,
    c.relkind AS object_kind,
    c.reloptions AS relation_options,
    i.indisvalid AS index_valid,
    obj_description(c.oid, 'pg_class') AS description,
    pg_get_indexdef(i.indexrelid) AS index_definition,
    CASE WHEN c.relkind = 'v' THEN pg_get_viewdef(c.oid) END AS view_definition,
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
WHERE c.relnamespace = 'content'::regnamespace;

CREATE TABLE public.content_baseline AS
SELECT
    object_name,
    object_kind,
    relation_options,
    index_valid,
    description,
    index_definition,
    view_definition,
    column_definitions,
    constraint_definitions
FROM public.content_catalog;

COMMENT ON VIEW public.content_catalog IS
'Current definition of each relation in the content schema.';
COMMENT ON TABLE public.content_baseline IS
'Definition of each content relation at migration time, for drift checks.';

-- +goose Up
-- Goose may be applying all versions at once. Verify both older catalogs
-- inside this transaction before updating the installed definitions.
LOCK TABLE
public.content_baseline, public.studio_baseline, content.records,
content.translations, content.models, content.model_fields,
content.collections, content.fields, content.releases,
content.release_fields, studio.accounts, studio.assignments,
studio.sessions
IN SHARE ROW EXCLUSIVE MODE;

-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (
        (TABLE public.content_catalog EXCEPT ALL TABLE public.content_baseline)
        UNION ALL
        (TABLE public.content_baseline EXCEPT ALL TABLE public.content_catalog)
    ) OR EXISTS (
        (TABLE public.studio_catalog EXCEPT ALL TABLE public.studio_baseline)
        UNION ALL
        (TABLE public.studio_baseline EXCEPT ALL TABLE public.studio_catalog)
    ) THEN
        RAISE EXCEPTION 'unexpected catalog before editorial upgrade';
    END IF;
END
$$;
-- +goose StatementEnd

ALTER TABLE content.records
ADD COLUMN revision bigint NOT NULL DEFAULT 1,
ADD COLUMN created_by text,
ADD CONSTRAINT valid_revision CHECK (revision BETWEEN 1 AND 9007199254740991),
ADD CONSTRAINT author_account FOREIGN KEY (created_by)
REFERENCES studio.accounts;

CREATE INDEX record_author ON content.records (created_by);

COMMENT ON COLUMN content.records.revision IS
'Concurrency token shared by every language and command on a record.';
COMMENT ON COLUMN content.records.created_by IS
'Creator account. NULL for imported records with no known author.';

ALTER TABLE content.translations
ADD COLUMN draft_slug text,
ADD COLUMN draft_model_version bigint,
ADD COLUMN ready_digest bytea,
ADD COLUMN private_fields jsonb,
ADD CONSTRAINT translation_model FOREIGN KEY (
    collection_key, draft_model_version
) REFERENCES content.models,
ADD CONSTRAINT draft_snapshot CHECK (
    (draft_model_version IS null AND draft_slug IS null)
    OR (
        draft_model_version IS NOT null AND draft IS NOT null
        AND jsonb_typeof(draft) = 'object'
    )
),
ADD CONSTRAINT ready_snapshot CHECK (
    ready_digest IS null OR (
        octet_length(ready_digest) = 32
        AND draft_model_version IS NOT null AND draft_slug IS NOT null
        AND length(btrim(draft_slug)) > 0
    )
),
ADD CONSTRAINT private_object CHECK (jsonb_typeof(private_fields) = 'object');

CREATE INDEX draft_model ON content.translations (
    collection_key, draft_model_version
);

COMMENT ON COLUMN content.translations.draft_slug IS
'Proposed address. NULL in legacy drafts or when unset or cleared.';
COMMENT ON COLUMN content.translations.draft_model_version IS
'Draft snapshot model. NULL without a draft or for legacy partial edits.';
COMMENT ON COLUMN content.translations.ready_digest IS
'Digest of approved draft, model, labels and address. NULL unless ready.';
COMMENT ON COLUMN content.translations.private_fields IS
'Editorial values retained on publication. NULL until first captured.';

CREATE TABLE content.locales (
    collection_key text,
    language_code text,
    CONSTRAINT collection_locale PRIMARY KEY (collection_key, language_code),
    CONSTRAINT locale_collection FOREIGN KEY (collection_key)
    REFERENCES content.collections,
    CONSTRAINT valid_locale CHECK (
        language_code COLLATE "C" ~ '^[a-z]{2,3}$'
    )
);

COMMENT ON TABLE content.locales IS
'One supported material language in a collection.';

CREATE TABLE content.field_labels (
    collection_key text,
    model_version bigint,
    field_key text,
    language_code text,
    field_label text NOT NULL,
    CONSTRAINT localized_field PRIMARY KEY (
        collection_key, model_version, field_key, language_code
    ),
    CONSTRAINT labeled_field FOREIGN KEY (
        collection_key, model_version, field_key
    ) REFERENCES content.model_fields,
    CONSTRAINT label_language CHECK (
        language_code COLLATE "C" ~ '^[a-z]{2,3}$'
    ),
    CONSTRAINT nonempty_label CHECK (length(btrim(field_label)) > 0)
);

COMMENT ON TABLE content.field_labels IS
'One localized field label in a model. Publications freeze a copy.';
COMMENT ON COLUMN content.field_labels.language_code IS
'Label language, independent of supported material languages.';

-- Preserve existing language coverage, including unpublished translations.
INSERT INTO content.locales (collection_key, language_code)
SELECT
    c.collection_key,
    l.language_code
FROM content.collections AS c
CROSS JOIN (VALUES ('pl'), ('en')) AS l (language_code)
UNION
SELECT
    collection_key,
    language_code
FROM content.translations;

-- Prefer a matching live label, then a historical one. Older installations
-- have no other dictionary, so use the stable key for missing translations.
WITH label_languages AS (
    SELECT
        collection_key,
        language_code
    FROM content.locales
    UNION
    SELECT
        collection_key,
        'ru' AS language_code
    FROM content.collections
),

historic AS (
    SELECT DISTINCT ON (
        f.collection_key, f.model_version, f.field_key, r.language_code
    )
        f.collection_key,
        f.model_version,
        f.field_key,
        r.language_code,
        f.field_label
    FROM content.release_fields AS f
    INNER JOIN content.releases AS r
        ON
            f.translation_id = r.translation_id
            AND f.publication_version = r.publication_version
    ORDER BY
        f.collection_key ASC,
        f.model_version ASC,
        f.field_key ASC,
        r.language_code ASC,
        r.is_live DESC,
        r.publication_version DESC,
        r.translation_id ASC
)

INSERT INTO
    content.field_labels (
        collection_key, model_version, field_key, language_code, field_label
    )
SELECT
    m.collection_key,
    m.model_version,
    m.field_key,
    l.language_code,
    coalesce(historic.field_label, m.field_key) AS field_label
FROM content.model_fields AS m
INNER JOIN label_languages AS l ON m.collection_key = l.collection_key
LEFT JOIN historic
    ON
        m.collection_key = historic.collection_key
        AND m.model_version = historic.model_version
        AND m.field_key = historic.field_key
        AND l.language_code = historic.language_code;

CREATE TABLE studio.editorial_audit (
    command_name text NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    login_name text NOT NULL,
    collection_key text NOT NULL,
    record_id text NOT NULL,
    languages text[] NOT NULL,
    previous_revision bigint NOT NULL,
    new_revision bigint NOT NULL,
    model_version bigint NOT NULL,
    publication_version bigint,
    CONSTRAINT command_revision PRIMARY KEY (
        collection_key, record_id, new_revision
    ),
    CONSTRAINT command_account FOREIGN KEY (login_name) REFERENCES
    studio.accounts,
    CONSTRAINT command_record FOREIGN KEY (collection_key, record_id)
    REFERENCES content.records (collection_key, record_id),
    CONSTRAINT command_model FOREIGN KEY (collection_key, model_version)
    REFERENCES content.models,
    CONSTRAINT known_command CHECK (
        command_name IN ('create', 'update', 'ready', 'publish')
    ),
    CONSTRAINT command_languages CHECK (
        cardinality(languages) > 0 AND array_ndims(languages) = 1
        AND array_position(languages, null) IS null
        -- Only initial creation and later edits can span languages.
        AND (
            previous_revision = 0 OR command_name = 'update'
            OR cardinality(languages) = 1
        )
    ),
    CONSTRAINT command_transition CHECK (
        previous_revision >= 0 AND new_revision = previous_revision + 1
        AND (command_name = 'create') = (previous_revision = 0)
        AND new_revision <= 9007199254740991
    ),
    CONSTRAINT command_release CHECK (
        (command_name = 'publish') = (publication_version IS NOT null)
        AND publication_version BETWEEN 1 AND 9007199254740991
    )
);

CREATE INDEX audit_actor ON studio.editorial_audit (login_name);
CREATE INDEX audit_model ON studio.editorial_audit (
    collection_key, model_version
);

COMMENT ON TABLE studio.editorial_audit IS
'One successful editorial command per record revision, without field values.';
COMMENT ON COLUMN studio.editorial_audit.languages IS
'Material languages affected by the command, one for ready or publish.';
COMMENT ON COLUMN studio.editorial_audit.previous_revision IS
'Zero only for creation. Legacy records enter the workflow at revision one.';
COMMENT ON COLUMN studio.editorial_audit.publication_version IS
'Release number of the affected translation. NULL outside publish.';

GRANT USAGE ON SCHEMA content TO studio_api;
GRANT SELECT ON
content.collections, content.models, content.fields, content.model_fields,
content.locales, content.field_labels TO studio_api;
GRANT SELECT, INSERT ON
content.records, content.translations, content.releases, content.release_fields
TO studio_api;
GRANT UPDATE (revision) ON content.records TO studio_api;
GRANT UPDATE (
    draft, draft_slug, draft_model_version, ready_digest, private_fields
) ON content.translations TO studio_api;
GRANT UPDATE (is_live) ON content.releases TO studio_api;
GRANT INSERT (
    command_name, login_name, collection_key, record_id, languages,
    previous_revision, new_revision, model_version, publication_version
) ON studio.editorial_audit TO studio_api;

TRUNCATE public.content_baseline, public.studio_baseline;
INSERT INTO public.content_baseline TABLE public.content_catalog;
INSERT INTO public.studio_baseline TABLE public.studio_catalog;

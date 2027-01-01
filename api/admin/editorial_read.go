package admin

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json/v2"
	"errors"
	"maps"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

type fieldSpec struct {
	Key      string
	Type     string
	Labels   map[string]string
	Required bool
	Public   bool
}

type editingModel struct {
	Version int64
	Public  bool
	Locales []string
	Fields  []fieldSpec
}

func currentModel(ctx context.Context, db querier, collection string) (editingModel, error) {
	var model editingModel
	err := db.QueryRow(ctx, `
SELECT m.model_version, c.is_public,
    ARRAY(SELECT language_code FROM content.locales WHERE collection_key=$1 ORDER BY 1),
    coalesce((
        SELECT json_agg(json_build_object(
            'Key',f.field_key,'Type',f.field_type,'Required',f.is_required,
            'Public',p.is_public,'Labels',(
                SELECT json_object_agg(l.language_code,l.field_label)
                FROM content.field_labels l
                WHERE l.collection_key=$1 AND l.model_version=m.model_version
                    AND l.field_key=f.field_key
            )
        ) ORDER BY f.ordinal)
        FROM content.model_fields f
        JOIN content.fields p USING (collection_key,field_key)
        WHERE f.collection_key=$1 AND f.model_version=m.model_version
    ),'[]')
FROM content.models m JOIN content.collections c USING (collection_key)
WHERE m.collection_key=$1 AND m.is_current`, collection).
		Scan(&model.Version, &model.Public, &model.Locales, &model.Fields)
	if errors.Is(err, pgx.ErrNoRows) {
		return model, notFound
	}
	return model, err
}

func (m editingModel) localized(language string) Model {
	result := Model{ModelVersion: m.Version, Locales: m.Locales, Fields: []Field{}}
	for _, field := range m.Fields {
		label := field.Labels[language]
		if label == "" {
			label = field.Key
		}
		result.Fields = append(result.Fields, Field{
			Key: field.Key, Type: field.Type, Label: label,
			Required: field.Required, Public: field.Public,
		})
	}
	return result
}

func (s *service) getModel(ctx context.Context, in *modelInput) (*modelOutput, error) {
	model, err := currentModel(ctx, s.db, in.Collection)
	if err != nil {
		return nil, editorialError(err)
	}
	return &modelOutput{Body: model.localized(in.LabelLocale)}, nil
}

func (s *service) listRecords(ctx context.Context, in *listInput) (*listOutput, error) {
	var out listOutput
	options := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	err := pgx.BeginTxFunc(ctx, s.db, options, func(tx pgx.Tx) error {
		ids, err := readyTranslations(ctx, tx, in.Collection)
		if err != nil {
			return err
		}
		return out.Body.load(ctx, tx, in, ids)
	})
	if err != nil {
		return nil, unavailable
	}
	for i := range out.Body.Items {
		item := &out.Body.Items[i]
		item.PathID = alternateID(item.ID)
	}
	return &out, nil
}

// Validate only approved snapshots, before filtering and counting in the same transaction.
// The ready_snapshot constraint requires a complete versioned draft for every candidate.
func readyTranslations(ctx context.Context, tx pgx.Tx, collection string) ([]string, error) {
	model, err := currentModel(ctx, tx, collection)
	if errors.Is(err, notFound) {
		// Records remain visible even without a current editing model.
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `
SELECT translation_id,language_code,draft_slug,draft_model_version,ready_digest,draft
FROM content.translations
WHERE collection_key=$1 AND ready_digest IS NOT NULL AND draft_model_version=$2`,
		collection, model.Version)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var d draft
		var edits []byte
		err := rows.Scan(&d.id, &d.Locale, &d.Slug, &d.ModelVersion, &d.readyDigest, &edits)
		if err != nil {
			return nil, err
		}
		if err := d.restore(model, collection, edits, nil, nil); err != nil {
			return nil, err
		}
		if d.State == stateReady {
			ids = append(ids, d.id)
		}
	}
	return ids, rows.Err()
}

func (list *RecordList) load(ctx context.Context, tx pgx.Tx, in *listInput, ids []string) error {
	// Count the same scoped records even when the requested page is empty.
	return tx.QueryRow(ctx, `
WITH translations AS NOT MATERIALIZED (
    SELECT t.record_id,t.language_code,
        CASE WHEN t.translation_id = ANY($6::text[]) THEN 'ready'
             WHEN t.draft IS NOT NULL OR r.slug IS NULL THEN 'draft'
             ELSE 'published' END AS state,
        CASE WHEN t.draft_model_version IS NULL THEN r.slug ELSE t.draft_slug END AS slug,
        r.publication_version
    FROM content.translations t
    LEFT JOIN content.releases r ON r.translation_id=t.translation_id AND r.is_live
    WHERE t.collection_key=$1
), matching AS (
    SELECT record_id,revision FROM content.records c
    WHERE c.collection_key=$1 AND (($2='' AND $3='') OR EXISTS (
        SELECT FROM translations t WHERE t.record_id=c.record_id
            AND ($2='' OR t.language_code=$2) AND ($3='' OR t.state=$3)
    ))
), page AS (
    SELECT * FROM matching ORDER BY record_id LIMIT $4 OFFSET $5
)
SELECT (SELECT count(*) FROM matching),
    coalesce(json_agg(json_build_object(
        'id',record_id,'revision',revision,'translations',coalesce((
            SELECT json_agg(json_build_object(
                'locale',language_code,'state',state,'slug',slug,
                'publicationVersion',publication_version
            ) ORDER BY language_code)
            FROM translations t WHERE t.record_id=page.record_id
        ),'[]')
    ) ORDER BY record_id),'[]')
FROM page`, in.Collection, in.Locale, in.State, in.Limit, in.Offset, ids).
		Scan(&list.Total, &list.Items)
}

// Existing IDs are arbitrary database strings, including dot segments and
// slashes. Reserve ~ for the URL-safe spelling and keep the original ID in JSON.
var simpleID = regexp.MustCompile("^[A-Za-z0-9_-]+$")

func alternateID(id string) string {
	if simpleID.MatchString(id) {
		return ""
	}
	return "~" + base64.RawURLEncoding.EncodeToString([]byte(id))
}

func (p *RecordPath) decodeID() error {
	suffix, encoded := strings.CutPrefix(p.ID, "~")
	if !encoded {
		return nil
	}
	data, err := base64.RawURLEncoding.DecodeString(suffix)
	id := string(data)
	if err != nil || !utf8.Valid(data) || strings.ContainsRune(id, 0) || alternateID(id) != p.ID {
		return invalid
	}
	p.ID = id
	return nil
}

func (s *service) getRecord(ctx context.Context, in *recordInput) (*recordOutput, error) {
	if err := in.decodeID(); err != nil {
		return nil, err
	}
	var out recordOutput
	// Read revision, model, drafts and live data from the same committed snapshot.
	options := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	err := pgx.BeginTxFunc(ctx, s.db, options, func(tx pgx.Tx) error {
		version, err := recordVersion(ctx, tx, in.RecordPath, false)
		if err != nil {
			return err
		}
		model, err := currentModel(ctx, tx, in.Collection)
		if err != nil {
			return err
		}
		rows, err := translations(ctx, tx, in.RecordPath, model, false)
		if err != nil {
			return err
		}
		record := Record{version, model.localized(in.LabelLocale), []Translation{}}
		for _, row := range rows {
			record.Translations = append(record.Translations, row.Translation)
		}
		out.Body = record
		return nil
	})
	if err != nil {
		return nil, editorialError(err)
	}
	return &out, nil
}

func recordVersion(ctx context.Context, tx pgx.Tx, path RecordPath,
	lock bool,
) (RecordVersion, error) {
	query := `
SELECT revision FROM content.records
WHERE collection_key=$1 AND record_id=$2`
	if lock {
		query += " FOR UPDATE"
	}
	version := RecordVersion{ID: path.ID, PathID: alternateID(path.ID)}
	err := tx.QueryRow(ctx, query, path.Collection, path.ID).Scan(&version.Revision)
	if errors.Is(err, pgx.ErrNoRows) {
		return version, notFound
	}
	return version, err
}

type draft struct {
	Translation
	id          string
	readyDigest []byte
}

func translations(ctx context.Context, tx pgx.Tx, path RecordPath,
	model editingModel, lock bool,
) ([]draft, error) {
	query := `
SELECT t.translation_id,t.language_code,t.draft_slug,t.draft_model_version,
    t.ready_digest,t.draft,t.private_fields,
    CASE WHEN r.is_live THEN json_build_object(
        'slug',r.slug,'publicationVersion',r.publication_version,'modelVersion',r.model_version
    ) END, (
        SELECT jsonb_object_agg(v.field_key,v.field_value)
        FROM content.release_fields v
        WHERE v.translation_id=t.translation_id AND v.publication_version=r.publication_version
    )
FROM content.translations t
LEFT JOIN content.releases r ON r.translation_id=t.translation_id AND r.is_live
WHERE t.collection_key=$1 AND t.record_id=$2 ORDER BY t.language_code`
	if lock {
		query += " FOR UPDATE OF t"
	}
	rows, err := tx.Query(ctx, query, path.Collection, path.ID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (draft, error) {
		var d draft
		var edits, private, live []byte
		err := row.Scan(&d.id, &d.Locale, &d.Slug, &d.ModelVersion, &d.readyDigest,
			&edits, &private, &d.Live, &live)
		if err != nil {
			return d, err
		}
		err = d.restore(model, path.Collection, edits, private, live)
		return d, err
	})
}

const (
	stateDraft     = "draft"
	stateReady     = "ready"
	statePublished = "published"
)

func (d *draft) restore(model editingModel, collection string, edits, private, live []byte) error {
	d.HasDraft = edits != nil
	d.State = stateDraft
	if !d.HasDraft && d.Live != nil {
		d.State = statePublished
	}
	d.Editable = d.restoreFields(model.Version, edits, private, live) && d.compatible(model)
	if !d.Editable {
		d.Fields = nil
		return nil
	}
	if d.readyDigest == nil || d.validate(model, collection) != nil {
		return nil
	}
	hash, err := d.fingerprint(model)
	if err != nil {
		return err
	}
	if bytes.Equal(d.readyDigest, hash) {
		d.State = stateReady
	}
	return nil
}

func (d *draft) restoreFields(version int64, edits, private, live []byte) bool {
	d.Fields = make(TranslationFields)
	// A versioned draft is complete, including a possibly cleared address.
	if d.ModelVersion != nil {
		return *d.ModelVersion == version && d.overlay(edits)
	}
	// A legacy draft overlays live data but has no known model version of its own.
	if d.Live != nil {
		d.Slug = &d.Live.Slug
		if !d.HasDraft {
			d.ModelVersion = &d.Live.ModelVersion
		}
		if d.Live.ModelVersion != version || !d.overlay(live) {
			return false
		}
	}
	return d.overlay(private) && d.overlay(edits)
}

func (d *draft) overlay(data []byte) bool {
	if data == nil {
		return true
	}
	var fields map[string]*string
	if json.Unmarshal(data, &fields) != nil || fields == nil {
		return false
	}
	maps.Copy(d.Fields, fields)
	return true
}

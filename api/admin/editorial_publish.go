package admin

import (
	"bytes"
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func (c *command) prepareOrPublish(ctx context.Context, tx pgx.Tx, d *draft) error {
	if !d.compatible(c.model) {
		return modelConflict
	}
	hash, err := d.fingerprint(c.model)
	if err != nil {
		return err
	}
	if c.name == actionPublish {
		if !bytes.Equal(d.readyDigest, hash) || d.Slug == nil || c.confirmation != *d.Slug {
			return notReady
		}
	}
	if err := d.validate(c.model, c.path.Collection); err != nil {
		if c.name == actionPublish {
			return notReady
		}
		return err
	}
	var taken bool
	err = tx.QueryRow(ctx, `
SELECT EXISTS (
    SELECT FROM content.releases
    WHERE collection_key=$1 AND language_code=$2 AND slug=$3 AND is_live AND translation_id<>$4
)`, c.path.Collection, d.Locale, d.Slug, d.id).Scan(&taken)
	if err != nil {
		return err
	}
	if taken {
		return slugConflict
	}
	if c.name == stateReady {
		d.State = stateReady
		d.readyDigest = hash
		return d.store(ctx, tx, c.model.Version)
	}
	return c.publish(ctx, tx, d)
}

func (c *command) publish(ctx context.Context, tx pgx.Tx, d *draft) error {
	_, err := tx.Exec(ctx, `
UPDATE content.releases SET is_live=false WHERE translation_id=$1 AND is_live`, d.id)
	if err != nil {
		return err
	}
	var version int64
	err = tx.QueryRow(ctx, `
INSERT INTO content.releases (
    collection_key,translation_id,publication_version,language_code,model_version,slug,is_live
)
SELECT $1,$2,coalesce(max(publication_version),0)+1,$3,$4,$5,true
FROM content.releases WHERE translation_id=$2
RETURNING publication_version`, c.path.Collection, d.id, d.Locale, c.model.Version, d.Slug).
		Scan(&version)
	if err != nil {
		// The live index arbitrates competing writers on different records.
		if pg, ok := errors.AsType[*pgconn.PgError](err); ok && pg.Code == "23505" &&
			pg.ConstraintName == "one_live_address" {
			return slugConflict
		}
		return err
	}
	c.publication = &version
	private := make(map[string]*string)
	for _, field := range c.model.Fields {
		value := d.Fields[field.Key]
		if !field.Public {
			private[field.Key] = value
			continue
		}
		if blank(value) {
			value = nil
		}
		_, err := tx.Exec(ctx, `
INSERT INTO content.release_fields (
    collection_key,translation_id,publication_version,model_version,field_key,
    field_type,is_required,field_label,field_value
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,coalesce(to_jsonb($9::text),'null'::jsonb))`,
			c.path.Collection, d.id, version, c.model.Version, field.Key,
			field.Type, field.Required,
			field.Labels[d.Locale], value)
		if err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, `
UPDATE content.translations SET draft=NULL,draft_slug=NULL,draft_model_version=NULL,
    ready_digest=NULL,private_fields=$2 WHERE translation_id=$1`, d.id, private)
	return err
}

package admin

import (
	"context"
	"crypto/rand"
	"errors"
	"reflect"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
)

type command struct {
	name         string
	path         RecordPath
	expected     PrepareTranslation
	changes      []TranslationChange
	locale       string
	confirmation string

	user        staffAccess
	model       editingModel
	record      RecordVersion
	drafts      []draft
	languages   []string
	publication *int64
}

const (
	actionCreate = "create"
	actionUpdate = "update"
)

func (s *service) createRecord(ctx context.Context, in *createInput) (*createOutput, error) {
	c := command{
		name: actionCreate, path: RecordPath{in.CollectionPath, rand.Text()},
		expected: PrepareTranslation{ModelVersion: in.Body.ModelVersion},
		changes:  in.Body.Translations,
	}
	if err := s.execute(ctx, &c); err != nil {
		return nil, err
	}
	return &createOutput{Body: c.record}, nil
}

func (s *service) updateRecord(ctx context.Context, in *updateInput) (*summaryOutput, error) {
	c := command{
		name: actionUpdate, path: in.RecordPath,
		expected: PrepareTranslation{in.Body.ModelVersion, in.Body.ExpectedRevision},
		changes:  in.Body.Translations,
	}
	if err := s.execute(ctx, &c); err != nil {
		return nil, err
	}
	return c.summary(), nil
}

func (s *service) readyTranslation(ctx context.Context, in *readyInput) (*summaryOutput, error) {
	c := command{name: stateReady, path: in.RecordPath, expected: in.Body, locale: in.Locale}
	if err := s.execute(ctx, &c); err != nil {
		return nil, err
	}
	return c.summary(), nil
}

func (s *service) publishTranslation(ctx context.Context,
	in *publishInput,
) (*publishOutput, error) {
	c := command{
		name: actionPublish, path: in.RecordPath, expected: in.Body.PrepareTranslation,
		locale: in.Locale, confirmation: in.Body.Slug,
	}
	if err := s.execute(ctx, &c); err != nil {
		return nil, err
	}
	return &publishOutput{Body: Published{c.record, c.locale, c.confirmation, *c.publication}}, nil
}

func (c *command) summary() *summaryOutput {
	slices.SortFunc(c.drafts, func(a, b draft) int { return strings.Compare(a.Locale, b.Locale) })
	out := Summary{RecordVersion: c.record, Translations: []TranslationSummary{}}
	for _, d := range c.drafts {
		t := TranslationSummary{Locale: d.Locale, State: d.State, Slug: d.Slug}
		if d.Live != nil {
			t.PublicationVersion = &d.Live.PublicationVersion
		}
		out.Translations = append(out.Translations, t)
	}
	return &summaryOutput{Body: out}
}

// All writers serialize on the shared record, including operations on distinct
// languages. A blocked writer must see both the winner and any intervening revocation.
func (s *service) execute(ctx context.Context, c *command) error {
	if err := c.path.decodeID(); err != nil {
		return err
	}
	c.user = ctx.Value(accessKey{}).(staffAccess)
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := c.open(ctx, tx); err != nil {
			return err
		}
		if err := c.apply(ctx, tx); err != nil {
			return err
		}
		if err := c.audit(ctx, tx); err != nil {
			return err
		}
		current, err := currentModel(ctx, tx, c.path.Collection)
		if errors.Is(err, notFound) || (err == nil && !reflect.DeepEqual(c.model, current)) {
			return modelConflict
		}
		if err != nil {
			return err
		}
		return c.user.recheck(ctx, tx)
	})
	return editorialError(err)
}

func (c *command) open(ctx context.Context, tx pgx.Tx) error {
	c.record = RecordVersion{ID: c.path.ID}
	if c.name != actionCreate {
		record, err := recordVersion(ctx, tx, c.path, true)
		if err != nil {
			return err
		}
		c.record = record
	}
	if err := c.user.recheck(ctx, tx); err != nil {
		return err
	}
	if c.record.Revision != c.expected.ExpectedRevision {
		return revisionConflict
	}
	model, err := currentModel(ctx, tx, c.path.Collection)
	if err != nil {
		return err
	}
	if model.Version != c.expected.ModelVersion || !model.supported() {
		return modelConflict
	}
	c.model = model
	c.record.Revision++
	if c.name == actionCreate {
		_, err = tx.Exec(ctx, `
INSERT INTO content.records (record_id,collection_key,created_by)
VALUES ($1,$2,$3)`, c.path.ID, c.path.Collection, c.user.login)
		return err
	}
	c.drafts, err = translations(ctx, tx, c.path, model, true)
	return err
}

func (c *command) audit(ctx context.Context, tx pgx.Tx) error {
	if c.name != actionCreate {
		_, err := tx.Exec(ctx, `
UPDATE content.records SET revision=$3
WHERE collection_key=$1 AND record_id=$2`, c.path.Collection, c.path.ID, c.record.Revision)
		if err != nil {
			return err
		}
	}
	_, err := tx.Exec(ctx, `
INSERT INTO studio.editorial_audit (
    command_name,login_name,collection_key,record_id,languages,
    previous_revision,new_revision,model_version,publication_version
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
		c.name, c.user.login, c.path.Collection, c.path.ID, c.languages,
		c.expected.ExpectedRevision, c.record.Revision, c.model.Version, c.publication)
	return err
}

func (c *command) apply(ctx context.Context, tx pgx.Tx) error {
	switch c.name {
	case actionCreate, actionUpdate:
		// Duplicate locales invalidate the request even if a draft is read-only.
		seen := make(map[string]bool, len(c.changes))
		for _, change := range c.changes {
			if seen[change.Locale] {
				return invalid
			}
			seen[change.Locale] = true
			c.languages = append(c.languages, change.Locale)
		}
		for _, change := range c.changes {
			if err := c.save(ctx, tx, change); err != nil {
				return err
			}
		}
		return nil
	case stateReady, actionPublish:
		d := c.find(c.locale)
		if d == nil {
			return notFound
		}
		c.languages = []string{d.Locale}
		return c.prepareOrPublish(ctx, tx, d)
	default:
		return invalid
	}
}

func (c *command) find(locale string) *draft {
	for i := range c.drafts {
		if c.drafts[i].Locale == locale {
			return &c.drafts[i]
		}
	}
	return nil
}

func (c *command) save(ctx context.Context, tx pgx.Tx, change TranslationChange) error {
	d := c.find(change.Locale)
	if d == nil {
		if !slices.Contains(c.model.Locales, change.Locale) {
			return invalid
		}
		c.drafts = append(c.drafts, draft{
			id: rand.Text(),
			Translation: Translation{
				Locale: change.Locale, Editable: true, Fields: make(TranslationFields),
			},
		})
		d = &c.drafts[len(c.drafts)-1]
		_, err := tx.Exec(ctx, `
INSERT INTO content.translations (translation_id,collection_key,record_id,language_code)
VALUES ($1,$2,$3,$4)`, d.id, c.path.Collection, c.path.ID, d.Locale)
		if err != nil {
			return err
		}
	}
	if err := d.merge(c.model, change); err != nil {
		return err
	}
	return d.store(ctx, tx, c.model.Version)
}

func (d *draft) store(ctx context.Context, tx pgx.Tx, version int64) error {
	_, err := tx.Exec(ctx, `
UPDATE content.translations
SET draft=$2,draft_slug=$3,draft_model_version=$4,ready_digest=$5
WHERE translation_id=$1`, d.id, d.Fields, d.Slug, version, d.readyDigest)
	return err
}

package content

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5/pgxpool"
)

type Publication struct {
	RecordID           string  `json:"recordId" minLength:"1" example:"r_101"`
	TranslationID      string  `json:"translationId" minLength:"1" example:"tr_201"`
	Locale             string  `json:"locale" pattern:"^[a-z]{2,3}$" example:"pl"`
	ModelVersion       int64   `json:"modelVersion" minimum:"1" maximum:"9007199254740991"`
	PublicationVersion int64   `json:"publicationVersion" minimum:"1" maximum:"9007199254740991"`
	Fields             []Field `json:"fields" nullable:"false" doc:"Visible fields in order."`
}

type Field struct {
	Key   string          `json:"key" minLength:"1" example:"title"`
	Type  string          `json:"type" minLength:"1" example:"text"`
	Label string          `json:"label" minLength:"1" example:"Tytuł"`
	Value json.RawMessage `json:"value" doc:"Text is a string or null. Skip unfamiliar types."`
}

const lookup = `
SELECT record_id, translation_id, language_code, model_version, publication_version, public_fields
FROM content.publications
WHERE collection_key = $1 AND slug = $2 AND language_code = $3`

func read(ctx context.Context, db *pgxpool.Pool, in *request) (Publication, error) {
	var p Publication
	err := db.QueryRow(ctx, lookup, in.Collection, in.Slug, in.Locale).Scan(
		&p.RecordID, &p.TranslationID, &p.Locale, &p.ModelVersion, &p.PublicationVersion, &p.Fields,
	)
	return p, err
}

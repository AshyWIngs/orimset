package admin

import (
	"encoding/json/v2"
	"net/http"
	"reflect"

	"github.com/AshyWIngs/orimset/api/internal/httperror"
	"github.com/danielgtaylor/huma/v2"
)

const (
	publishOperation = "publishTranslation"
	studioCollection = "/api/v1/studio/collections/{collection}"
	recordsPath      = studioCollection + "/records"
	recordPath       = recordsPath + "/{id}"
	translationPath  = recordPath + "/translations/{locale}"
	actionEdit       = "edit"
	actionPublish    = "publish"
)

var (
	notFound         = httperror.New(http.StatusNotFound, "not_found")
	modelConflict    = httperror.New(http.StatusConflict, "model_conflict")
	revisionConflict = httperror.New(http.StatusConflict, "revision_conflict")
	slugConflict     = httperror.New(http.StatusConflict, "slug_conflict")
	notReady         = httperror.New(http.StatusConflict, "not_ready")
)

type FieldError struct {
	Code   string `json:"code" enum:"invalid_field"`
	Locale string `json:"locale"`
	Key    string `json:"key"`
}

func (f FieldError) Error() string  { return f.Code }
func (f FieldError) GetStatus() int { return http.StatusUnprocessableEntity }

func invalidField(locale, key string) FieldError {
	return FieldError{"invalid_field", locale, key}
}

type CollectionPath struct {
	Collection string `path:"collection" pattern:"^([.]*[^./][^/]*|[.]{3,})$" example:"articles"`
}

type RecordPath struct {
	CollectionPath
	ID string `path:"id" pattern:"^~?[A-Za-z0-9_-]+$" doc:"Use pathId when present, else id."`
}

type modelInput struct {
	CollectionPath
	LabelLocale string `query:"labelLocale" pattern:"^[a-z]{2,3}$" default:"ru"`
}

type listInput struct {
	CollectionPath
	Locale string `query:"locale" pattern:"^[a-z]{2,3}$"`
	State  string `query:"state" enum:"draft,ready,published"`
	Limit  int    `query:"limit" minimum:"1" maximum:"100" default:"20"`
	Offset int    `query:"offset" minimum:"0" default:"0"`
}

type recordInput struct {
	RecordPath
	LabelLocale string `query:"labelLocale" pattern:"^[a-z]{2,3}$" default:"ru"`
}

type Field struct {
	Key      string `json:"key"`
	Type     string `json:"type"`
	Label    string `json:"label"`
	Required bool   `json:"required"`
	Public   bool   `json:"public"`
}

type Model struct {
	ModelVersion int64    `json:"modelVersion"`
	Locales      []string `json:"locales" nullable:"false"`
	Fields       []Field  `json:"fields" nullable:"false"`
}

type RecordVersion struct {
	ID       string `json:"id"`
	PathID   string `json:"pathId,omitempty" doc:"Alternate path segment for an opaque ID."`
	Revision int64  `json:"revision"`
}

type TranslationSummary struct {
	Locale             string  `json:"locale"`
	State              string  `json:"state" enum:"draft,ready,published"`
	Slug               *string `json:"slug"`
	PublicationVersion *int64  `json:"publicationVersion"`
}

type Summary struct {
	RecordVersion
	Translations []TranslationSummary `json:"translations" nullable:"false"`
}

type RecordList struct {
	Items []Summary `json:"items" nullable:"false"`
	Total int64     `json:"total"`
}

type LiveRelease struct {
	_                  struct{} `json:"-" nullable:"true"`
	Slug               string   `json:"slug"`
	ModelVersion       int64    `json:"modelVersion"`
	PublicationVersion int64    `json:"publicationVersion"`
}

type TranslationFields map[string]*string

// Both Huma and JSON v2 must distinguish a read-only translation from an empty form.
func (f TranslationFields) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]*string(f), json.FormatNilMapAsNull(true))
}

type Translation struct {
	Locale       string            `json:"locale"`
	State        string            `json:"state" enum:"draft,ready,published"`
	Slug         *string           `json:"slug"`
	Editable     bool              `json:"editable" doc:"Compatible with the current model."`
	ModelVersion *int64            `json:"modelVersion" doc:"Draft or live version if known."`
	Fields       TranslationFields `json:"fields" nullable:"true"`
	HasDraft     bool              `json:"hasDraft"`
	Live         *LiveRelease      `json:"live"`
}

type Record struct {
	RecordVersion
	Model        Model         `json:"model"`
	Translations []Translation `json:"translations" nullable:"false"`
}

// Omitted preserves the previous slug. Explicit null clears it.
type SlugChange struct {
	set   bool
	value *string
}

func (s *SlugChange) UnmarshalJSON(data []byte) error {
	s.set = true
	return json.Unmarshal(data, &s.value)
}

func (SlugChange) Schema(huma.Registry) *huma.Schema {
	return &huma.Schema{Type: huma.TypeString, Nullable: true}
}

type FieldChanges map[string]*string

// Only individual values can be cleared. Omission skips this method entirely.
func (f *FieldChanges) UnmarshalJSON(data []byte) error {
	if err := json.Unmarshal(data, (*map[string]*string)(f)); err != nil {
		return err
	}
	if *f == nil {
		return invalid
	}
	return nil
}

type TranslationChange struct {
	Locale string       `json:"locale" pattern:"^[a-z]{2,3}$"`
	Slug   SlugChange   `json:"slug,omitempty" doc:"Omit to preserve. Null clears it."`
	Fields FieldChanges `json:"fields,omitempty" doc:"Omit to preserve. Null clears a key."`
}

type DraftChanges struct {
	ModelVersion int64               `json:"modelVersion" minimum:"1" maximum:"9007199254740991"`
	Translations []TranslationChange `json:"translations" minItems:"1" nullable:"false"`
}

type UpdateDraft struct {
	DraftChanges
	ExpectedRevision int64 `json:"expectedRevision" minimum:"1" maximum:"9007199254740991"`
}

type PrepareTranslation struct {
	ModelVersion     int64 `json:"modelVersion" minimum:"1" maximum:"9007199254740991"`
	ExpectedRevision int64 `json:"expectedRevision" minimum:"1" maximum:"9007199254740991"`
}

type ConfirmPublication struct {
	PrepareTranslation
	Slug string `json:"slug" doc:"Exact address of the prepared translation."`
}

type Published struct {
	RecordVersion
	Locale             string `json:"locale"`
	Slug               string `json:"slug"`
	PublicationVersion int64  `json:"publicationVersion"`
}

type EditorialWrite struct {
	WriteInput
	Origin string `header:"Origin" required:"true" doc:"Studio HTTPS origin."`
}

type createInput struct {
	EditorialWrite
	CollectionPath
	Body DraftChanges
}

type updateInput struct {
	EditorialWrite
	RecordPath
	Body UpdateDraft
}

type TranslationPath struct {
	EditorialWrite
	RecordPath
	Locale string `path:"locale" pattern:"^[a-z]{2,3}$"`
}

type readyInput struct {
	TranslationPath
	Body PrepareTranslation
}

type publishInput struct {
	TranslationPath
	Body ConfirmPublication
}

type modelOutput struct{ Body Model }
type listOutput struct{ Body RecordList }
type recordOutput struct{ Body Record }
type createOutput struct{ Body RecordVersion }
type summaryOutput struct{ Body Summary }
type publishOutput struct{ Body Published }

func (s *service) registerEditorial(api huma.API, authority string) {
	operation := func(id, method, path, summary string,
		failures ...httperror.Error,
	) huma.Operation {
		errors := []httperror.Error{invalid, unauthenticated, forbidden, unavailable}
		op := huma.Operation{
			OperationID: id, Method: method, Path: path, Summary: summary,
			Responses:   httperror.Responses(append(errors, failures...)...),
			Security:    []map[string][]string{{sessionScheme: {}}},
			Middlewares: huma.Middlewares{s.editorialGuard(authority)},
		}
		if method != http.MethodGet {
			op.Description = "Send the Studio HTTPS Origin and the token from login or getSession."
			if id != publishOperation {
				op.Responses["422"] = &huma.Response{
					Description: "Invalid field for this translation",
					Content: map[string]*huma.MediaType{
						jsonType: {Schema: huma.SchemaFromType(
							api.OpenAPI().Components.Schemas, reflect.TypeFor[FieldError](),
						)},
					},
				}
			}
		}
		return op
	}
	huma.Register(api, operation("getModel", http.MethodGet, studioCollection+"/model",
		"Read the current editing model and localized field labels", notFound), s.getModel)
	huma.Register(api, operation("listRecords", http.MethodGet, recordsPath,
		"List records matching both filters in the same translation"), s.listRecords)
	huma.Register(api, operation("getRecord", http.MethodGet, recordPath,
		"Open drafts and current release addresses", notFound), s.getRecord)
	create := operation("createRecord", http.MethodPost, recordsPath,
		"Create a record with one or more drafts", notFound, modelConflict)
	create.DefaultStatus = http.StatusCreated
	huma.Register(api, create, s.createRecord)
	huma.Register(api, operation("updateRecord", http.MethodPatch, recordPath,
		"Save all translation changes atomically", notFound, modelConflict, revisionConflict),
		s.updateRecord)
	huma.Register(api, operation("readyTranslation", http.MethodPost, translationPath+"/ready",
		"Validate and prepare one translation", notFound, modelConflict, revisionConflict,
		slugConflict), s.readyTranslation)
	huma.Register(api, operation(publishOperation, http.MethodPost, translationPath+"/publish",
		"Confirm the prepared address and publish one translation", notFound, modelConflict,
		revisionConflict, slugConflict, notReady), s.publishTranslation)
}

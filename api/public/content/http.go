package content

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humago"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	jsonType  = "application/json"
	localeKey = "locale"
	prefix    = "/api/v1/content/"
	route     = prefix + "{collection}/{slug}"
)

var language = regexp.MustCompile("^[a-z]{2,3}$")

type request struct {
	Collection string `path:"collection" pattern:"^([.]*[^./][^/]*|[.]{3,})$" example:"articles"`
	Slug       string `path:"slug" pattern:"^([.]*[^./][^/]*|[.]{3,})$" example:"wiosna"`
	Locale     string `query:"locale" required:"true" pattern:"^[a-z]{2,3}$" example:"pl"`
}

type response struct {
	Body Publication
}

// The envelope stays open to new field types. The text constraint applies
// only when the discriminator is "text".
func (Field) TransformSchema(_ huma.Registry, s *huma.Schema) *huma.Schema {
	s.Properties["value"] = &huma.Schema{
		Description: "Text is a string or null. Skip unfamiliar types.",
		Examples:    []any{"Wiosna"},
	}
	s.Extensions = map[string]any{
		"if": map[string]any{
			"properties": map[string]any{"type": map[string]string{"const": "text"}},
		},
		"then": map[string]any{"properties": map[string]any{
			"value": &huma.Schema{Type: huma.TypeString, Nullable: true},
		}},
	}
	return s
}

type failure struct {
	status int
	Code   string `json:"code"`
}

func (e failure) GetStatus() int { return e.status }
func (e failure) Error() string  { return e.Code }

var (
	invalid     = failure{http.StatusBadRequest, "invalid_request"}
	missing     = failure{http.StatusNotFound, "content_not_found"}
	unavailable = failure{http.StatusServiceUnavailable, "storage_unavailable"}
)

func errorResponses() map[string]*huma.Response {
	responses := make(map[string]*huma.Response)
	for _, e := range []failure{invalid, missing, unavailable} {
		schema := &huma.Schema{
			Type: huma.TypeObject, Required: []string{"code"}, AdditionalProperties: false,
			Properties: map[string]*huma.Schema{
				"code": {Type: huma.TypeString, Enum: []any{e.Code}},
			},
		}
		responses[strconv.Itoa(e.status)] = &huma.Response{
			Description: http.StatusText(e.status),
			Content:     map[string]*huma.MediaType{jsonType: {Schema: schema}},
		}
	}
	return responses
}

func Handler(db *pgxpool.Pool) http.Handler {
	cfg := huma.DefaultConfig("Orimset Content API", "1.0.0")
	cfg.CreateHooks = nil
	cfg.SchemasPath = ""
	cfg.DocsRenderer = huma.DocsRendererSwaggerUI
	cfg.DocsRendererConfig = map[string]any{"validatorUrl": nil}
	cfg.Formats = map[string]huma.Format{jsonType: huma.DefaultFormats[jsonType]}
	router := http.NewServeMux()
	api := humago.New(router, cfg)
	huma.Register(api, huma.Operation{
		OperationID: "readContent", Method: http.MethodGet, Path: route,
		Summary:     "Read a published translation",
		Description: "Supply one explicit language. There is no fallback to another translation.",
		Responses:   errorResponses(),
	}, func(ctx context.Context, in *request) (*response, error) {
		ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		p, err := read(ctx, db, in)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, missing
		}
		if err != nil {
			return nil, unavailable
		}
		return &response{Body: p}, nil
	})
	registerDocs(router)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == cfg.DocsPath {
			router.ServeHTTP(localDocs{w}, r)
			return
		}
		if !strings.HasPrefix(r.URL.Path, prefix) || r.Method != http.MethodGet {
			router.ServeHTTP(w, r)
			return
		}
		path, canonical := strings.CutPrefix(r.URL.EscapedPath(), prefix)
		collection, slug, _ := strings.Cut(path, "/")
		w.Header().Set("Cache-Control", "no-store")
		// Preserve multiplicity and parse errors before Huma binds scalar parameters.
		query, err := url.ParseQuery(r.URL.RawQuery)
		if !canonical || err != nil || len(query) != 1 || len(query[localeKey]) != 1 ||
			!language.MatchString(query.Get(localeKey)) ||
			!segment(collection) || !segment(slug) {
			w.Header().Set("Content-Type", jsonType)
			w.WriteHeader(invalid.status)
			_ = json.NewEncoder(w).Encode(invalid)
			return
		}
		r.URL.RawQuery = query.Encode()
		router.ServeHTTP(w, r)
	})
}

func segment(encoded string) bool {
	s, err := url.PathUnescape(encoded)
	return err == nil && s != "" && s != "." && s != ".." &&
		utf8.ValidString(s) && !strings.ContainsAny(s, "/\x00")
}

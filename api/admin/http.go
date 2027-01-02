// Package admin implements the Studio API on its private listener.
package admin

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json/v2"
	"errors"
	"mime"
	"net/http"
	"time"

	"github.com/AshyWIngs/orimset/api/internal/docs"
	"github.com/AshyWIngs/orimset/api/internal/httperror"
	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humago"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	sessionScheme     = "session"
	contentType       = "Content-Type"
	csrfHeader        = "X-CSRF-Token"
	sessionPath       = "/api/v1/studio/session"
	csrfPath          = "/api/v1/studio/csrf"
	jsonType          = "application/json"
	sessionName       = "__Host-studio-session"
	challengeName     = "__Host-studio-csrf"
	sessionDuration   = 8 * time.Hour
	challengeDuration = 10 * time.Minute
)

type Credentials struct {
	Login    string `json:"login" pattern:"^[a-z][a-z0-9._-]{0,63}$" maxLength:"64"`
	Password string `json:"password" minLength:"1" maxLength:"256" writeOnly:"true"`
}

type Session struct {
	Login       string       `json:"login"`
	CSRFToken   string       `json:"csrfToken"`
	ExpiresAt   time.Time    `json:"expiresAt"`
	Permissions []Permission `json:"permissions" nullable:"false"`
}

type SessionInput struct {
	Token string `cookie:"__Host-studio-session" hidden:"true"`
}

type WriteInput struct {
	SessionInput
	CSRFToken string `header:"X-CSRF-Token" required:"true"`
}

type loginInput struct {
	WriteInput
	Body Credentials
}

type sessionOutput struct{ Body Session }
type loginOutput struct {
	Cookies []string `header:"Set-Cookie"`
	Body    Session
}
type logoutOutput struct {
	Cookie string `header:"Set-Cookie"`
}
type challengeOutput struct {
	Cookie string `header:"Set-Cookie"`
	Body   struct {
		CSRFToken string `json:"csrfToken"`
	}
}

var (
	invalid         = httperror.New(http.StatusBadRequest, "invalid_request")
	denied          = httperror.New(http.StatusUnauthorized, "invalid_credentials")
	unauthenticated = httperror.New(http.StatusUnauthorized, "unauthenticated")
	forbidden       = httperror.New(http.StatusForbidden, "forbidden")
	unavailable     = httperror.New(http.StatusServiceUnavailable, "storage_unavailable")
)

type service struct {
	db         *pgxpool.Pool
	challenges challenges
}

func Handler(db *pgxpool.Pool, authority string) http.Handler {
	cfg := docs.Config("Orimset Studio API")
	format := cfg.Formats[jsonType]
	format.Unmarshal = func(data []byte, v any) error {
		return json.Unmarshal(data, v, json.RejectUnknownMembers(true))
	}
	cfg.Formats[jsonType] = format
	// Huma uses this format internally for validation errors. The response
	// writer below discards their details and emits the Studio error contract.
	cfg.Formats["application/problem+json"] = format
	router := http.NewServeMux()
	api := humago.New(router, cfg)
	api.OpenAPI().Components.SecuritySchemes = map[string]*huma.SecurityScheme{
		"challenge":   {Type: "apiKey", In: "cookie", Name: challengeName},
		sessionScheme: {Type: "apiKey", In: "cookie", Name: sessionName},
	}
	s := &service{db: db}
	huma.Register(api, huma.Operation{
		OperationID: "getCsrf", Method: http.MethodGet, Path: csrfPath,
		Summary:   "Issue a single-use sign-in token and cookie valid for ten minutes",
		Responses: httperror.Responses(invalid),
	}, s.challenge)
	huma.Register(api, huma.Operation{
		OperationID: "login", Method: http.MethodPost, Path: sessionPath,
		Summary:      "Sign in for eight hours and replace any presented session",
		Description:  "Send the Studio HTTPS Origin and the token and cookie from getCsrf.",
		Responses:    httperror.Responses(invalid, denied, forbidden, unavailable),
		Security:     []map[string][]string{{"challenge": {}}},
		MaxBodyBytes: 8192,
	}, s.login)
	auth := []map[string][]string{{sessionScheme: {}}}
	huma.Register(api, huma.Operation{
		OperationID: "getSession", Method: http.MethodGet, Path: sessionPath,
		Summary:   "Read the current session and its current permissions",
		Responses: httperror.Responses(unauthenticated, unavailable), Security: auth,
	}, s.current)
	huma.Register(api, huma.Operation{
		OperationID: "logout", Method: http.MethodDelete, Path: sessionPath,
		Summary:     "Revoke the current session",
		Description: "Send the Studio HTTPS Origin and the token from login or getSession.",
		Responses:   httperror.Responses(unauthenticated, forbidden, unavailable), Security: auth,
		DefaultStatus: http.StatusNoContent,
	}, s.logout)
	s.registerMessages(api)
	s.registerEditorial(api, authority)
	docs.Register(router)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		r.Header.Set("Accept", jsonType)
		switch r.URL.Path {
		case cfg.DocsPath:
			w = docs.Local{ResponseWriter: w}
		case csrfPath:
			if r.URL.RawQuery != "" {
				invalid.Send(w)
				return
			}
		case sessionPath:
			ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
			defer cancel()
			r = r.WithContext(ctx)
			if err := s.guard(r, authority); err != nil {
				err.Send(w)
				return
			}
			fallthrough
		default:
			w = &safeResponse{ResponseWriter: w}
		}
		router.ServeHTTP(w, r)
	})
}

// Suppress Huma's validation diagnostics, which may include submitted values.
type safeResponse struct {
	http.ResponseWriter
	rejected bool
}

func (w *safeResponse) WriteHeader(status int) {
	// Huma validation errors use problem+json. Only the typed Studio
	// field error is allowed to pass through with its original status.
	if status == http.StatusUnprocessableEntity && w.Header().Get(contentType) == jsonType {
		w.ResponseWriter.WriteHeader(status)
		return
	}
	switch status {
	case http.StatusBadRequest, http.StatusUnsupportedMediaType, http.StatusRequestEntityTooLarge,
		http.StatusUnprocessableEntity, http.StatusRequestTimeout:
		w.rejected = true
		invalid.Send(w.ResponseWriter)
	default:
		w.ResponseWriter.WriteHeader(status)
	}
}

func (w *safeResponse) Write(data []byte) (int, error) {
	if w.rejected {
		return len(data), nil
	}
	return w.ResponseWriter.Write(data)
}

type requestCheck func(context.Context, *http.Request, *huma.Operation) (
	context.Context, *httperror.Error,
)

// Keep authorization, input validation and the handler under one deadline.
func guarded(check requestCheck) func(huma.Context, func(huma.Context)) {
	return func(c huma.Context, next func(huma.Context)) {
		r, w := humago.Unwrap(c)
		ctx, cancel := context.WithTimeout(c.Context(), 5*time.Second)
		defer cancel()
		authorized, failure := check(ctx, r, c.Operation())
		if failure != nil {
			failure.Send(w)
			return
		}
		next(huma.WithContext(c, authorized))
	}
}

func (s *service) requireSession(ctx context.Context, r *http.Request) (
	string, Session, *httperror.Error,
) {
	cookies := r.CookiesNamed(sessionName)
	if len(cookies) != 1 || cookies[0].Value == "" {
		return "", Session{}, &unauthenticated
	}
	token := cookies[0].Value
	data, err := session(ctx, s.db, token)
	if err != nil {
		if errors.Is(err, unauthenticated) {
			return "", Session{}, &unauthenticated
		}
		return "", Session{}, &unavailable
	}
	return token, data, nil
}

func (s *service) guard(r *http.Request, authority string) *httperror.Error {
	if len(r.CookiesNamed(sessionName)) > 1 {
		if r.Method == http.MethodPost {
			return &forbidden
		}
		return &unauthenticated
	}
	if r.Method != http.MethodPost && r.Method != http.MethodDelete {
		return nil
	}
	if !validHeaders(r.Header, authority) {
		return &forbidden
	}
	if r.Method == http.MethodPost {
		return s.guardLogin(r)
	}
	return nil
}

func validHeaders(header http.Header, authority string) bool {
	return len(header.Values("Origin")) == 1 && header.Get("Origin") == "https://"+authority &&
		len(header.Values(csrfHeader)) == 1 && header.Get(csrfHeader) != ""
}

func (s *service) guardLogin(r *http.Request) *httperror.Error {
	header := r.Header
	cookies := r.CookiesNamed(challengeName)
	if len(cookies) != 1 || !s.challenges.consume(cookies[0].Value, header.Get(csrfHeader)) {
		return &forbidden
	}
	return checkJSON(header)
}

func checkJSON(header http.Header) *httperror.Error {
	ct, _, err := mime.ParseMediaType(header.Get(contentType))
	if err != nil || ct != jsonType || len(header.Values(contentType)) != 1 {
		return &invalid
	}
	return nil
}

func cookie(name, value string, lifetime time.Duration) string {
	c := &http.Cookie{Name: name, Value: value, Path: "/", MaxAge: int(lifetime.Seconds()),
		Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode}
	return c.String()
}

func (s *service) challenge(context.Context, *struct{}) (*challengeOutput, error) {
	raw := rand.Text()
	out := &challengeOutput{Cookie: cookie(challengeName, raw, challengeDuration)}
	out.Body.CSRFToken = s.challenges.issue(raw)
	return out, nil
}

func (s *service) login(ctx context.Context, in *loginInput) (*loginOutput, error) {
	token := rand.Text()
	data, err := s.signIn(ctx, in.Body, in.Token, token)
	if err != nil {
		return nil, err
	}
	return &loginOutput{Cookies: []string{
		cookie(challengeName, "", -time.Second), cookie(sessionName, token, sessionDuration),
	}, Body: data}, nil
}

func (s *service) current(ctx context.Context, in *SessionInput) (*sessionOutput, error) {
	if in.Token == "" {
		return nil, unauthenticated
	}
	data, err := session(ctx, s.db, in.Token)
	if err != nil {
		return nil, err
	}
	return &sessionOutput{Body: data}, nil
}

func (s *service) logout(ctx context.Context, in *WriteInput) (*logoutOutput, error) {
	if in.Token == "" {
		return nil, unauthenticated
	}
	if subtle.ConstantTimeCompare([]byte(csrf(in.Token)), []byte(in.CSRFToken)) != 1 {
		return nil, forbidden
	}
	if err := s.revoke(ctx, in.Token); err != nil {
		return nil, err
	}
	return &logoutOutput{Cookie: cookie(sessionName, "", -time.Second)}, nil
}

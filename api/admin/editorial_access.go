package admin

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/AshyWIngs/orimset/api/internal/httperror"
	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humago"
	"github.com/jackc/pgx/v5"
)

type staffAccess struct {
	token      string
	login      string
	permission Permission
}

type accessKey struct{}

func (s *service) editorialGuard(authority string) func(huma.Context, func(huma.Context)) {
	return func(c huma.Context, next func(huma.Context)) {
		r, w := humago.Unwrap(c)
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		user, failure := s.authorize(ctx, r, authority, c.Operation())
		if failure != nil {
			failure.Send(w)
			return
		}
		next(huma.WithContext(c, context.WithValue(ctx, accessKey{}, user)))
	}
}

// Check the session before Huma reads any body or reports input errors.
func (s *service) authorize(ctx context.Context, r *http.Request, authority string,
	op *huma.Operation,
) (staffAccess, *httperror.Error) {
	var user staffAccess
	cookies := r.CookiesNamed(sessionName)
	if len(cookies) != 1 || cookies[0].Value == "" {
		return user, &unauthenticated
	}
	user.token = cookies[0].Value
	data, err := session(ctx, s.db, user.token)
	if err != nil {
		if errors.Is(err, unauthenticated) {
			return user, &unauthenticated
		}
		return user, &unavailable
	}
	user.login = data.Login
	user.permission = Permission{r.PathValue("collection"), actionEdit}
	if op.OperationID == publishOperation {
		user.permission.Action = actionPublish
	}
	if !slices.Contains(data.Permissions, user.permission) {
		return user, &forbidden
	}
	if op.Method != http.MethodGet {
		token := r.Header.Get(csrfHeader)
		if !validHeaders(r.Header, authority) ||
			subtle.ConstantTimeCompare([]byte(data.CSRFToken), []byte(token)) != 1 {
			return user, &forbidden
		}
		if failure := checkJSON(r.Header); failure != nil {
			return user, failure
		}
	}
	return user, checkParameters(r, op)
}

func checkParameters(r *http.Request, op *huma.Operation) *httperror.Error {
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return &invalid
	}
	for name, values := range query {
		known := slices.ContainsFunc(op.Parameters, func(p *huma.Param) bool {
			return p.In == "query" && p.Name == name
		})
		if !known || len(values) != 1 || values[0] == "" {
			return &invalid
		}
	}
	r.URL.RawQuery = query.Encode()
	for _, p := range op.Parameters {
		if p.In == "path" && !validSegment(r.PathValue(p.Name)) {
			return &invalid
		}
	}
	return nil
}

func validSegment(value string) bool {
	return value != "" && value != "." && value != ".." &&
		utf8.ValidString(value) && !strings.ContainsAny(value, "/\x00")
}

// Repeat after waiting for locks. now() would freeze expiry at transaction start.
func (u staffAccess) recheck(ctx context.Context, tx pgx.Tx) error {
	a := assignment{Collection: u.permission.Collection}
	err := tx.QueryRow(ctx, `
SELECT coalesce(a.role_key,'')
FROM studio.sessions s
LEFT JOIN studio.assignments a
  ON a.login_name=s.login_name AND a.collection_key=$3
WHERE s.token_digest=$1 AND s.login_name=$2 AND s.expires_at>clock_timestamp()`,
		digest(u.token), u.login, a.Collection).Scan(&a.Role)
	if errors.Is(err, pgx.ErrNoRows) {
		return unauthenticated
	}
	if err != nil {
		return err
	}
	if !a.allows(u.permission) {
		return forbidden
	}
	return nil
}

func editorialError(err error) error {
	if err == nil {
		return nil
	}
	if safe, ok := errors.AsType[huma.StatusError](err); ok {
		return safe
	}
	return unavailable
}

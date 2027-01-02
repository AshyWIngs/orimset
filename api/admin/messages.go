package admin

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/AshyWIngs/orimset/api/internal/httperror"
	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humago"
)

type messagesInput struct {
	Locale string `query:"locale" required:"true" enum:"ru,en,pl,kk"`
}

type StudioMessages struct {
	Locale   string            `json:"locale" enum:"ru,en,pl,kk" doc:"Requested language."`
	Messages map[string]string `json:"messages" nullable:"false" doc:"Plain text by UI key."`
}

type messagesOutput struct{ Body StudioMessages }
type messageKeysContext struct{}

func (s *service) registerMessages(api huma.API) {
	const fallback = "Missing translations fall back to Russian for the same key."
	huma.Register(api, huma.Operation{
		OperationID: "getLoginMessages", Method: http.MethodGet, Path: "/api/v1/studio/ui/login",
		Summary:     "Read sign-in texts independently of the current session",
		Description: fallback,
		Responses:   httperror.Responses(invalid, unavailable),
		Middlewares: huma.Middlewares{s.messageGuard(false)},
	}, s.messages)
	huma.Register(api, huma.Operation{
		OperationID: "getWorkspaceMessages", Method: http.MethodGet,
		Path:        "/api/v1/studio/ui/workspace",
		Summary:     "Read workspace texts allowed by the current session and permissions",
		Description: fallback,
		Responses:   httperror.Responses(invalid, unauthenticated, unavailable),
		Security:    []map[string][]string{{sessionScheme: {}}},
		Middlewares: huma.Middlewares{s.messageGuard(true)},
	}, s.messages)
}

func (s *service) messageGuard(workspace bool) func(huma.Context, func(huma.Context)) {
	return func(c huma.Context, next func(huma.Context)) {
		r, w := humago.Unwrap(c)
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		keys := loginKeys
		if workspace {
			_, data, failure := s.requireSession(ctx, r)
			if failure != nil {
				failure.Send(w)
				return
			}
			keys = workspaceKeys(data.Permissions)
		}
		// Exactly one parameter, including no empty segments ignored by ParseQuery.
		if strings.Contains(r.URL.RawQuery, "&") || checkParameters(r, c.Operation()) != nil {
			invalid.Send(w)
			return
		}
		next(huma.WithContext(c, context.WithValue(ctx, messageKeysContext{}, keys)))
	}
}

func (s *service) messages(ctx context.Context, in *messagesInput) (*messagesOutput, error) {
	keys := ctx.Value(messageKeysContext{}).([]string)
	out := &messagesOutput{Body: StudioMessages{Locale: in.Locale}}
	err := s.db.QueryRow(ctx, `
SELECT jsonb_object_agg(message_key, message_text)
FROM (
    SELECT DISTINCT ON (message_key) message_key, message_text
    FROM studio.ui_messages
    WHERE message_key = ANY($1) AND language_code IN ($2, 'ru')
    ORDER BY message_key, (language_code = $2) DESC
) AS localized`, keys, in.Locale).Scan(&out.Body.Messages)
	if err != nil || len(out.Body.Messages) != len(keys) {
		return nil, unavailable
	}
	return out, nil
}

func workspaceKeys(permissions []Permission) []string {
	keys := []string{"admin.logout", "admin.noAccess", "admin.accessChanged", "admin.logoutFailed"}
	if slices.Contains(permissions, Permission{"articles", actionEdit}) {
		keys = append(keys, "admin.collection.articles")
	}
	hasAction := func(action string) bool {
		return slices.ContainsFunc(permissions, func(p Permission) bool {
			return p.Action == action
		})
	}
	if hasAction(actionEdit) {
		keys = append(keys, editorKeys...)
	}
	if hasAction(actionPublish) {
		keys = append(keys, publisherKeys...)
	}
	return keys
}

var loginKeys = []string{
	"admin.login.title", "admin.login.user", "admin.login.password", "admin.login.submit",
	"admin.login.denied", "admin.login.expired", "ui.language", "ui.theme", "ui.light",
	"ui.dark", "ui.loading", "ui.unavailable", "ui.retry", "ui.invalid",
}

var editorKeys = []string{
	"admin.list.records", "admin.list.create", "admin.list.empty", "admin.list.noResults",
	"admin.list.reset", "admin.list.all", "admin.list.state", "admin.list.previous",
	"admin.list.next", "admin.list.total", "admin.list.open", "admin.list.back",
	"admin.list.noAddress", "admin.editor.new", "admin.editor.language", "admin.editor.add",
	"admin.editor.draft", "admin.editor.ready", "admin.editor.published",
	"admin.editor.live", "admin.editor.slug", "admin.editor.private",
	"admin.editor.required", "admin.editor.save", "admin.editor.scope", "admin.editor.saved",
	"admin.editor.unsaved", "admin.editor.discard", "admin.editor.stay",
	"admin.editor.prepare", "admin.editor.prepareScope", "admin.editor.saveFirst",
	"admin.editor.readOnly", "admin.editor.fieldError", "admin.editor.addressError",
	"admin.editor.missing", "admin.editor.revisionConflict", "admin.editor.modelConflict",
	"admin.editor.slugConflict", "admin.editor.notReady", "admin.editor.reload",
	"admin.editor.unknown",
}

var publisherKeys = []string{
	"admin.publish.action", "admin.publish.review", "admin.publish.confirm",
	"admin.publish.cancel", "admin.publish.done",
}

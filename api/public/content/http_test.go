package content

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestInvalidRequestNeedsNoStore(t *testing.T) {
	mux := Handler(nil)
	for _, path := range []string{
		"articles/wiosna?locale=pl&locale=pl",
		"articles/wiosna?locale=%00",
		"articles/wiosna?locale=pl&other=%ZZ",
		"articles/one%2Ftwo?locale=pl",
		"%ff/wiosna?locale=pl",
		"articles/%00?locale=pl",
		"articles/%2F?locale=pl",
		"articles/%2E?locale=pl",
		"%2e%2e/wiosna?locale=pl",
		"articles/?locale=pl",
	} {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/content/"+path, nil)
		out := httptest.NewRecorder()
		mux.ServeHTTP(out, req)
		if out.Code != 400 || out.Body.String() != "{\"code\":\"invalid_request\"}\n" {
			t.Errorf("%s: %d %s", path, out.Code, out.Body)
		}
	}
}

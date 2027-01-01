package admin

import (
	"crypto/rand"
	"encoding/json/v2"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestChallengeReplay(t *testing.T) {
	var c challenges
	raw := rand.Text()
	token := c.issue(raw)
	if c.consume(rand.Text(), token) || c.consume(raw, rand.Text()) {
		t.Fatal("accepted a mismatched challenge")
	}
	var winners atomic.Int32
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if c.consume(raw, token) {
				winners.Add(1)
			}
		})
	}
	wg.Wait()
	if winners.Load() != 1 {
		t.Fatal("expected exactly one successful request")
	}
	var stale challenges
	token = stale.issue(raw)
	stale.slots[0].until = time.Now()
	if stale.consume(raw, token) {
		t.Fatal("accepted expired challenge")
	}
}

const authority = "studio.localhost:41329"

func prepareLogin(t *testing.T, h http.Handler, body string) *http.Request {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, csrfPath, nil))
	var out challengeOutput
	if err := json.Unmarshal(rec.Body.Bytes(), &out.Body); err != nil {
		t.Fatal("missing sign-in token")
	}
	r := httptest.NewRequest(http.MethodPost, sessionPath, strings.NewReader(body))
	res := rec.Result()
	defer func() { _ = res.Body.Close() }()
	r.AddCookie(res.Cookies()[0])
	r.Header.Set("Origin", "https://"+authority)
	r.Header.Set(contentType, jsonType)
	r.Header.Set(csrfHeader, out.Body.CSRFToken)
	return r
}

func TestInvalidCredentialsInput(t *testing.T) {
	h := Handler(nil, authority)
	secret := rand.Text()
	for _, bad := range []string{
		"",
		"{",
		`{"login":"employee","password":"` + secret + `","password":"` + secret + `"}`,
		`{"login":"employee","password":"` + secret + `","extra":true}`,
		`{"login":"employee","password":"` + strings.Repeat(secret, 400) + `"}`,
	} {
		r := prepareLogin(t, h, bad)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if rec.Code != 400 || strings.TrimSpace(rec.Body.String()) != `{"code":"invalid_request"}` {
			t.Fatalf("unexpected validation response (status %d)", rec.Code)
		}
	}
}

func TestAmbiguousWriteHeaders(t *testing.T) {
	h := Handler(nil, authority)
	for _, header := range []string{"Origin", csrfHeader, "Cookie"} {
		r := prepareLogin(t, h, "{}")
		r.Header.Add(header, r.Header.Get(header))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if rec.Code != 403 {
			t.Errorf("expected 403 for repeated %s, got %d", header, rec.Code)
		}
	}
}

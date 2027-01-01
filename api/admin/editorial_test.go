package admin

import (
	"bytes"
	"encoding/json/v2"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSessionPrecedesEditorialInputErrors(t *testing.T) {
	h := Handler(nil, authority)
	const root = "/api/v1/studio/collections/articles/records"
	for _, request := range []struct{ method, path string }{
		{http.MethodGet, root + "?limit=-1"},
		{http.MethodPatch, root + "/missing"},
		{http.MethodPost, root + "/missing/translations/pl/publish"},
	} {
		for _, cookies := range []string{"", sessionName + "=a; " + sessionName + "=b"} {
			r := httptest.NewRequest(request.method, request.path, strings.NewReader("{"))
			r.Header.Set("Cookie", cookies)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, r)
			if rec.Code != 401 || rec.Header().Get("Cache-Control") != "no-store" ||
				strings.TrimSpace(rec.Body.String()) != `{"code":"unauthenticated"}` {
				t.Errorf("expected private 401 for %s, got %d", request.method, rec.Code)
			}
		}
	}
}

func TestLegacyPartialEdits(t *testing.T) {
	d := draft{Translation: Translation{Live: &LiveRelease{Slug: "old", ModelVersion: 1}}}
	live := []byte(`{"title":"Old","body":"First","summary":"Prior"}`)
	d.restore(1, nil, []byte(`{"title":"Changed","summary":null}`), nil, live)
	if d.incompatible || !d.HasDraft || *d.Slug != "old" || *d.Fields["body"] != "First" ||
		*d.Fields["title"] != "Changed" || d.Fields["summary"] != nil {
		t.Fatal("a partial edit must preserve omitted values and clear explicit nulls")
	}
	v := int64(1)
	d.Slug = nil
	d.restore(1, &v, []byte(`{"summary":null}`), nil, live)
	if d.Slug != nil || len(d.Fields) != 1 {
		t.Fatal("a complete snapshot must not restore cleared live values")
	}
}

func TestIncompatibleEditsStayReadOnly(t *testing.T) {
	d := draft{Translation: Translation{Live: &LiveRelease{ModelVersion: 1}}}
	live := []byte(`{"title":"Old"}`)
	d.restore(2, nil, nil, nil, live)
	if !d.incompatible || d.HasDraft || d.Live == nil {
		t.Fatal("an incompatible release must remain visible and read-only")
	}
	d.restore(1, nil, []byte(`{"title":false}`), nil, live)
	if !d.incompatible {
		t.Fatal("incompatible legacy data must not be silently replaced")
	}
}

const (
	localePL = "pl"
	titleKey = "title"
)

func textModel() editingModel {
	return editingModel{
		Version: 1, Public: true, Locales: []string{localePL},
		Fields: []fieldSpec{{
			Key: titleKey, Type: "text", Labels: map[string]string{localePL: "Tytuł"},
			Public: true, Required: true,
		}},
	}
}

func TestApprovalBindsFieldsAddressAndLabels(t *testing.T) {
	model := textModel()
	original := "Original"
	d := draft{Translation: Translation{
		Locale: localePL, Slug: &original, Fields: map[string]*string{titleKey: &original},
	}}
	approval, err := d.fingerprint(model)
	if err != nil {
		t.Fatal(err)
	}
	d.readyDigest = approval
	for _, body := range []string{
		`{"locale":"pl","fields":{"title":"Original"}}`,
		`{"locale":"pl","slug":"Original"}`,
	} {
		var change TranslationChange
		if err := json.Unmarshal([]byte(body), &change); err != nil {
			t.Fatal(err)
		}
		if d.merge(model, change) != nil || !bytes.Equal(d.readyDigest, approval) {
			t.Fatal("identical edits should retain approval")
		}
	}
	model.Fields[0].Labels[localePL] = "New label"
	digest, err := d.fingerprint(model)
	if err != nil || bytes.Equal(digest, approval) {
		t.Fatal("changed release labels must invalidate approval")
	}
	var clearSlug TranslationChange
	if err := json.Unmarshal([]byte(`{"locale":"pl","slug":null}`), &clearSlug); err != nil {
		t.Fatal(err)
	}
	if d.merge(model, clearSlug) != nil || d.Slug != nil || d.readyDigest != nil {
		t.Fatal("explicit null must clear the address and approval")
	}
}

func TestPublicationValidation(t *testing.T) {
	const collection = "articles"
	model := textModel()
	address := "żółć%FF?"
	d := draft{Translation: Translation{
		Locale: localePL, Slug: &address, Fields: map[string]*string{titleKey: &address},
	}}
	limit := strings.Repeat("ą", (2048-len(collection)-len(localePL))/2)
	for _, slug := range []string{limit, address, "a\\b", "a#b", "a?b", "%2e", "%2F"} {
		d.Slug = &slug
		if err := d.validate(model, collection); err != nil {
			t.Fatal("the portal encodes literal reserved characters as segment data")
		}
	}
	for _, slug := range []string{limit + "a", "", " ", ".", "..", "a/b", "\x00"} {
		d.Slug = &slug
		if !errors.Is(d.validate(model, collection), invalidField(localePL, "slug")) {
			t.Error("expected invalid publication address")
		}
	}
	d.Slug = &address
	whitespace := " \u00a0\ufeff\t"
	d.Fields[titleKey] = &whitespace
	if !errors.Is(d.validate(model, collection), invalidField(localePL, titleKey)) {
		t.Error("required text must also be visible to the portal")
	}
	model.Fields[0].Public = false
	if !errors.Is(d.validate(model, collection), modelConflict) {
		t.Error("a private value cannot satisfy a required release field")
	}
}

func TestOpaqueRecordIDs(t *testing.T) {
	for _, id := range []string{"abc-123", "archive/42", ".", "..", "~Li4", "Łódź"} {
		segment := alternateID(id)
		if segment == "" {
			segment = id
		}
		p := RecordPath{ID: segment}
		if !validSegment(segment) || p.decodeID() != nil || p.ID != id {
			t.Fatal("record ID did not round trip")
		}
	}
	for _, bad := range []string{"~YQ", "~AA", "~_w", "~a"} {
		p := RecordPath{ID: bad}
		if !errors.Is(p.decodeID(), invalid) {
			t.Error("unexpected alias or invalid record ID")
		}
	}
}

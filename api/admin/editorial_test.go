package admin

import (
	"bytes"
	"encoding/json/v2"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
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
			r.Header.Set(cookieHeader, cookies)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, r)
			if rec.Code != 401 || rec.Header().Get("Cache-Control") != "no-store" ||
				strings.TrimSpace(rec.Body.String()) != `{"code":"unauthenticated"}` {
				t.Errorf("expected private 401 for %s, got %d", request.method, rec.Code)
			}
		}
	}
}

func TestTranslationChanges(t *testing.T) {
	for _, body := range []string{
		`{"locale":"pl","fields":null}`,
		`{"locale":"pl","fields":{"title":"New","title":null}}`,
		`{"locale":"pl","fields":{},"fields":{}}`,
		`{"locale":"pl","fields":{},"unknown":true}`,
	} {
		var change TranslationChange
		if json.Unmarshal([]byte(body), &change, json.RejectUnknownMembers(true)) == nil {
			t.Errorf("accepted invalid change %s", body)
		}
	}
	var changes []TranslationChange
	body := `[{"locale":"pl"},{"locale":"en","fields":{}},{"locale":"fr","fields":{"title":null}}]`
	if err := json.Unmarshal([]byte(body), &changes); err != nil {
		t.Fatal(err)
	}
	value, ok := changes[2].Fields[titleKey]
	if changes[0].Fields != nil || changes[1].Fields == nil || !ok || value != nil {
		t.Fatal("omission, an empty object and clearing one value must be distinct")
	}
}

func TestLegacyPartialEdits(t *testing.T) {
	model := textModel()
	model.Fields = append(model.Fields, fieldSpec{Key: "body", Type: textType},
		fieldSpec{Key: "summary", Type: textType})
	d := draft{Translation: Translation{
		Locale: localePL, Live: &LiveRelease{Slug: legacySlug, ModelVersion: 1},
	}}
	live := []byte(`{"title":"Old","body":"First","summary":"Prior"}`)
	edits := []byte(`{"title":"Changed","summary":null}`)
	if err := d.restore(model, articles, edits, nil, live); err != nil {
		t.Fatal(err)
	}
	if !d.Editable || !d.HasDraft || d.ModelVersion != nil || *d.Slug != legacySlug ||
		*d.Fields["body"] != "First" || *d.Fields["title"] != "Changed" ||
		d.Fields["summary"] != nil {
		t.Fatal("a partial edit must preserve omitted values and clear explicit nulls")
	}
	d.Slug = nil
	d.ModelVersion = &model.Version
	if err := d.restore(model, articles, []byte(`{"summary":null}`), nil, live); err != nil {
		t.Fatal(err)
	}
	if d.Slug != nil || len(d.Fields) != 1 {
		t.Fatal("a complete snapshot must not restore cleared live values")
	}
}

func TestIncompatibleEditsStayReadOnly(t *testing.T) {
	model := textModel()
	old := int64(2)
	for _, tc := range []struct {
		version *int64
		edits   []byte
		live    *LiveRelease
		want    *int64
	}{
		{nil, nil, &LiveRelease{ModelVersion: old, Slug: legacySlug}, &old},
		{nil, []byte(`{"title":false}`), &LiveRelease{ModelVersion: 1}, nil},
		{nil, []byte(`{"missing":"legacy"}`), nil, nil},
		{&old, []byte(`{"title":"Old"}`), nil, &old},
	} {
		d := draft{Translation: Translation{
			Locale: localePL, ModelVersion: tc.version, Live: tc.live,
		}}
		if err := d.restore(model, articles, tc.edits, nil, []byte(`{"title":"Old"}`)); err != nil {
			t.Fatal(err)
		}
		if d.Editable || d.Fields != nil || d.HasDraft != (tc.edits != nil) ||
			d.Live != tc.live || !reflect.DeepEqual(tc.want, d.ModelVersion) {
			t.Fatalf("incompatible metadata or fields: %+v", d.Translation)
		}
		if !errors.Is(d.merge(model, TranslationChange{}), modelConflict) {
			t.Fatal("incompatible data must not be silently replaced")
		}
	}
}

func TestDisabledTranslation(t *testing.T) {
	model := textModel()
	en := draft{Translation: Translation{Locale: "en", ModelVersion: &model.Version}}
	edits := []byte(`{"title":"Orchard at dawn"}`)
	if err := en.restore(model, articles, edits, nil, nil); err != nil {
		t.Fatal(err)
	}
	if en.Editable || en.Fields != nil {
		t.Fatal("a disabled translation must be read-only with null fields")
	}
	change := TranslationChange{Locale: en.Locale}
	for _, tc := range []struct {
		name    string
		changes []TranslationChange
		want    error
	}{
		{"existing", []TranslationChange{change}, modelConflict},
		{"duplicate", []TranslationChange{change, change}, invalid},
		{"new", []TranslationChange{{Locale: "fr"}}, invalid},
	} {
		c := command{
			name: actionUpdate, model: model, drafts: []draft{en}, changes: tc.changes,
		}
		if err := c.apply(t.Context(), nil); !errors.Is(err, tc.want) {
			t.Errorf("%s: got %v, want %v", tc.name, err, tc.want)
		}
	}
}

func TestTranslationFieldsJSON(t *testing.T) {
	for _, tc := range []struct {
		fields TranslationFields
		want   string
	}{
		{nil, `"fields":null`},
		{TranslationFields{}, `"fields":{}`},
	} {
		data, err := json.Marshal(Translation{Fields: tc.fields})
		if err != nil || !bytes.Contains(data, []byte(tc.want)) {
			t.Fatalf("expected %s, got %s, %v", tc.want, data, err)
		}
	}
}

const (
	textType   = "text"
	legacySlug = "old"
	articles   = "articles"
	localePL   = "pl"
	titleKey   = "title"
)

func textModel() editingModel {
	return editingModel{
		Version: 1, Public: true, Locales: []string{localePL},
		Fields: []fieldSpec{{
			Key: titleKey, Type: textType, Labels: map[string]string{localePL: "Tytuł"},
			Public: true, Required: true,
		}},
	}
}

func TestApprovalBindsFieldsAddressAndLabels(t *testing.T) {
	model := textModel()
	original := "Original"
	d := draft{Translation: Translation{
		Locale: localePL, Slug: &original, Editable: true,
		Fields: TranslationFields{titleKey: &original},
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

func TestRestoredApproval(t *testing.T) {
	model := textModel()
	slug := "slug"
	const original = `{"title":"First"}`
	d := draft{Translation: Translation{
		Locale: localePL, Slug: &slug, ModelVersion: &model.Version,
	}}
	restore := func(edits, state string) {
		t.Helper()
		if err := d.restore(model, articles, []byte(edits), nil, nil); err != nil {
			t.Fatal(err)
		}
		if d.State != state {
			t.Fatalf("expected %s after restoring draft, got %s", state, d.State)
		}
	}
	approve := func() {
		t.Helper()
		hash, err := d.fingerprint(model)
		if err != nil {
			t.Fatal(err)
		}
		d.readyDigest = hash
	}
	restore(original, stateDraft)
	approve()
	restore(original, stateReady)
	restore(`{"title":"Changed"}`, stateDraft)
	if err := d.merge(model, TranslationChange{}); err != nil || d.State != stateDraft {
		t.Fatal("an unchanged draft must not regain stale approval on save")
	}
	restore(original, stateReady)
	model.Fields[0].Labels[localePL] = "Renamed"
	restore(original, stateDraft)
	// Even a matching digest cannot authorize invalid publication data.
	const empty = `{"title":" "}`
	restore(empty, stateDraft)
	approve()
	restore(empty, stateDraft)
}

func TestPublicationValidation(t *testing.T) {
	model := textModel()
	address := "żółć%FF?"
	d := draft{Translation: Translation{
		Locale: localePL, Slug: &address, Fields: map[string]*string{titleKey: &address},
	}}
	limit := strings.Repeat("ą", (2048-len(articles)-len(localePL))/2)
	for _, slug := range []string{limit, address, "a\\b", "a#b", "a?b", "%2e", "%2F"} {
		d.Slug = &slug
		if err := d.validate(model, articles); err != nil {
			t.Fatal("the portal encodes literal reserved characters as segment data")
		}
	}
	for _, slug := range []string{limit + "a", "", " ", ".", "..", "a/b", "\x00"} {
		d.Slug = &slug
		if !errors.Is(d.validate(model, articles), invalidField(localePL, "slug")) {
			t.Error("expected invalid publication address")
		}
	}
	d.Slug = &address
	whitespace := " \u00a0\ufeff\t"
	d.Fields[titleKey] = &whitespace
	if !errors.Is(d.validate(model, articles), invalidField(localePL, titleKey)) {
		t.Error("required text must also be visible to the portal")
	}
	model.Fields[0].Public = false
	if !errors.Is(d.validate(model, articles), modelConflict) {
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

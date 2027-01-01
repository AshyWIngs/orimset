package admin

import (
	"crypto/sha256"
	"encoding/json/v2"
	"maps"
	"reflect"
	"slices"
	"strings"
	"unicode"
)

func (m editingModel) supported() bool {
	for _, field := range m.Fields {
		if field.Type != "text" {
			return false
		}
	}
	return true
}

func (m editingModel) known(key string) bool {
	return slices.ContainsFunc(m.Fields, func(f fieldSpec) bool { return key == f.Key })
}

func (d *draft) compatible(model editingModel) bool {
	if d.incompatible || !slices.Contains(model.Locales, d.Locale) {
		return false
	}
	for key := range d.Fields {
		if !model.known(key) {
			return false
		}
	}
	return true
}

func (model editingModel) validateChange(change TranslationChange) error {
	for key, value := range change.Fields {
		if !model.known(key) {
			return invalidField(change.Locale, key)
		}
		if value != nil && strings.ContainsRune(*value, 0) {
			return invalid
		}
	}
	if change.Slug.set && change.Slug.value != nil && strings.ContainsRune(*change.Slug.value, 0) {
		return invalid
	}
	return nil
}

func (d *draft) merge(model editingModel, change TranslationChange) error {
	if !d.compatible(model) {
		return modelConflict
	}
	if err := model.validateChange(change); err != nil {
		return err
	}
	fields := maps.Clone(d.Fields)
	maps.Copy(fields, change.Fields)
	if !reflect.DeepEqual(fields, d.Fields) ||
		(change.Slug.set && !reflect.DeepEqual(change.Slug.value, d.Slug)) {
		d.readyDigest = nil
	}
	if change.Slug.set {
		d.Slug = change.Slug.value
	}
	d.Fields = fields
	d.HasDraft = true
	d.State = stateDraft
	if d.readyDigest != nil {
		d.State = stateReady
	}
	return nil
}

// The portal also trims the byte order mark when checking required text.
func blank(value *string) bool {
	return value == nil || strings.TrimFunc(*value, func(r rune) bool {
		return unicode.IsSpace(r) || r == '\ufeff'
	}) == ""
}

// Bound the complete live address in UTF-8 bytes. Leave room for tuple
// overhead in the unique B-tree index on standard 8 KiB PostgreSQL pages.
const maxAddressBytes = 2048

func (d *draft) validate(model editingModel, collection string) error {
	if !model.Public {
		return modelConflict
	}
	if blank(d.Slug) || !validSegment(*d.Slug) ||
		len(collection)+len(d.Locale)+len(*d.Slug) > maxAddressBytes {
		return invalidField(d.Locale, "slug")
	}
	for _, field := range model.Fields {
		// The public view requires a released row for every mandatory field.
		// A required private field cannot be copied into that snapshot.
		if field.Required && !field.Public || field.Public && field.Labels[d.Locale] == "" {
			return modelConflict
		}
		if field.Required && blank(d.Fields[field.Key]) {
			return invalidField(d.Locale, field.Key)
		}
	}
	return nil
}

// Approval is local to the translation. Other language edits advance the record
// revision without changing the data or labels approved for this publication.
func (d *draft) fingerprint(model editingModel) ([]byte, error) {
	snapshot := struct {
		ID     string
		Locale string
		Slug   *string
		Fields map[string]*string
		Model  editingModel
	}{d.id, d.Locale, d.Slug, d.Fields, model}
	data, err := json.Marshal(snapshot, json.Deterministic(true))
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(data)
	return sum[:], nil
}

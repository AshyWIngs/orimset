package admin

import (
	"slices"
	"testing"
)

func TestCollectionPolicy(t *testing.T) {
	const collection = "articles"
	edit := Permission{collection, "edit"}
	publish := Permission{collection, "publish"}
	for _, tc := range []struct {
		role string
		want []Permission
	}{
		{"editor", []Permission{edit}},
		{"publisher", []Permission{edit, publish}},
		{"unknown", []Permission{}},
	} {
		t.Run(tc.role, func(t *testing.T) {
			a := assignment{collection, tc.role}
			cases := []Permission{edit, publish, {"news", "publish"}, {collection, "delete"}}
			for _, p := range cases {
				if a.allows(p) != slices.Contains(tc.want, p) {
					t.Errorf("unexpected authorization for %v", p)
				}
			}
			if got := permissions([]assignment{a}); !slices.Equal(got, tc.want) {
				t.Errorf("session permissions %v, want %v", got, tc.want)
			}
		})
	}
}

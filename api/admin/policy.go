package admin

const (
	editor    = "editor"
	publisher = "publisher"
)

type Permission struct {
	Collection string `json:"collection"`
	Action     string `json:"action" enum:"edit,publish"`
}

type assignment struct{ Collection, Role string }

func (a assignment) allows(p Permission) bool {
	if a.Collection == "" || a.Collection != p.Collection {
		return false
	}
	switch p.Action {
	case "edit":
		return a.Role == editor || a.Role == publisher
	case "publish":
		return a.Role == publisher
	default:
		return false
	}
}

func permissions(assignments []assignment) []Permission {
	list := []Permission{}
	for _, a := range assignments {
		for _, action := range []string{"edit", "publish"} {
			p := Permission{a.Collection, action}
			if a.allows(p) {
				list = append(list, p)
			}
		}
	}
	return list
}

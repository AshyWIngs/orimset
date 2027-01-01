// Package httperror keeps Huma response schemas and wire errors in sync.
package httperror

import (
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/danielgtaylor/huma/v2"
)

const jsonType = "application/json"

type Error struct {
	status int
	Code   string `json:"code"`
}

func New(status int, code string) Error {
	return Error{status: status, Code: code}
}

func (e Error) GetStatus() int { return e.status }
func (e Error) Error() string  { return e.Code }

func (e Error) Send(w http.ResponseWriter) {
	w.Header().Set("Content-Type", jsonType)
	w.WriteHeader(e.status)
	_ = json.NewEncoder(w).Encode(e)
}

func Responses(failures ...Error) map[string]*huma.Response {
	responses := make(map[string]*huma.Response)
	for _, e := range failures {
		status := strconv.Itoa(e.status)
		if response := responses[status]; response != nil {
			code := response.Content[jsonType].Schema.Properties["code"]
			code.Enum = append(code.Enum, e.Code)
			continue
		}
		schema := &huma.Schema{
			Type: huma.TypeObject, Required: []string{"code"}, AdditionalProperties: false,
			Properties: map[string]*huma.Schema{
				"code": {Type: huma.TypeString, Enum: []any{e.Code}},
			},
		}
		responses[status] = &huma.Response{
			Description: http.StatusText(e.status),
			Content:     map[string]*huma.MediaType{jsonType: {Schema: schema}},
		}
	}
	return responses
}

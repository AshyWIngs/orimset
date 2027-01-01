package docs

import (
	"bytes"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"
)

// Huma pins the Swagger UI distribution and its integrity hashes in the
// renderer. Serve those exact assets from the installation, including offline.
const distribution = "https://unpkg.com/swagger-ui-dist@5.34.0/"

func Config(title string) huma.Config {
	const jsonType = "application/json"
	cfg := huma.DefaultConfig(title, "1.0.0")
	cfg.CreateHooks = nil
	cfg.SchemasPath = ""
	cfg.DocsRenderer = huma.DocsRendererSwaggerUI
	cfg.DocsRendererConfig = map[string]any{"validatorUrl": nil}
	cfg.Formats = map[string]huma.Format{jsonType: huma.DefaultFormats[jsonType]}
	return cfg
}

func Register(mux *http.ServeMux) {
	for _, name := range []string{"swagger-ui.css", "swagger-ui-bundle.js"} {
		mux.HandleFunc("GET /"+name, func(w http.ResponseWriter, r *http.Request) {
			http.ServeFile(w, r, "node_modules/swagger-ui-dist/"+name)
		})
	}
}

type Local struct{ http.ResponseWriter }

func (w Local) Write(page []byte) (int, error) {
	const policy = "Content-Security-Policy"
	local := strings.NewReplacer(
		distribution+"swagger-ui.css", "'self'",
		distribution+"swagger-ui-bundle.js", "'self'",
	)
	w.Header().Set(policy, local.Replace(w.Header().Get(policy)))
	_, err := w.ResponseWriter.Write(bytes.ReplaceAll(page, []byte(distribution), []byte("/")))
	if err != nil {
		return 0, err
	}
	return len(page), nil
}

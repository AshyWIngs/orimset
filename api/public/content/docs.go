package content

import (
	"bytes"
	"net/http"
	"strings"
)

// Huma pins the Swagger UI distribution and its integrity hashes in the
// renderer. Serve those exact assets from the installation, including offline.
const distribution = "https://unpkg.com/swagger-ui-dist@5.34.0/"

func registerDocs(mux *http.ServeMux, router http.Handler, path string) {
	mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
		router.ServeHTTP(localDocs{w}, r)
	})
	for _, name := range []string{"swagger-ui.css", "swagger-ui-bundle.js"} {
		mux.HandleFunc("GET /"+name, func(w http.ResponseWriter, r *http.Request) {
			http.ServeFile(w, r, "node_modules/swagger-ui-dist/"+name)
		})
	}
}

type localDocs struct{ http.ResponseWriter }

func (w localDocs) Write(page []byte) (int, error) {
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

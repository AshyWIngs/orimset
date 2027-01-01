package main

import (
	"bufio"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const (
	studioHost  = "studio.localhost:18443"
	schemaPath  = "/openapi.json"
	sessionPath = "/api/v1/studio/session"
	contentPath = "/api/v1/content/"
)

func socketPath(t *testing.T) string {
	t.Helper()
	// Unix socket names are limited to 103 bytes on macOS. Avoid the test
	// name in the directory, since TMPDIR can already include the job ID.
	dir, err := os.MkdirTemp("", "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.Remove(dir); err != nil {
			t.Error(err)
		}
	})
	return filepath.Join(dir, "s")
}

func start(t *testing.T, socket string) *url.URL {
	t.Helper()
	ctx, stop := context.WithTimeout(t.Context(), 10*time.Second)
	reader, writer := io.Pipe()
	done := make(chan error, 1)
	go func() {
		err := serve(ctx, writer)
		_ = writer.CloseWithError(err)
		done <- err
	}()
	t.Cleanup(func() {
		stop()
		_ = reader.Close()
		if err := <-done; err != nil {
			t.Error(err)
		}
		if socket != "" {
			if _, err := os.Lstat(socket); !errors.Is(err, os.ErrNotExist) {
				t.Error("Studio socket not removed on shutdown")
			}
		}
	})
	line, err := bufio.NewReader(reader).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	origin, err := url.Parse(strings.TrimSpace(line))
	if err != nil || origin.Scheme != "http" || origin.Hostname() != "127.0.0.1" ||
		origin.Port() == "" || origin.Port() == "0" {
		t.Fatal("expected a dynamic loopback URL")
	}
	return origin
}

func check(t *testing.T, client *http.Client, origin *url.URL, host, path string, want int) string {
	t.Helper()
	r, err := http.NewRequestWithContext(t.Context(), http.MethodGet, origin.String()+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	r.Host = host
	r.Header.Set("X-Forwarded-Host", studioHost)
	resp, err := client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != want {
		t.Fatalf("%s %s: got %d, want %d", host, path, resp.StatusCode, want)
	}
	return string(body)
}

func TestStandaloneContent(t *testing.T) {
	for _, key := range []string{socketEnv, authorityEnv} {
		t.Setenv(key, "")
		if err := os.Unsetenv(key); err != nil {
			t.Fatal(err)
		}
	}
	origin := start(t, "")
	client := &http.Client{Transport: &http.Transport{}, Timeout: 3 * time.Second}
	defer client.CloseIdleConnections()
	body := check(t, client, origin, origin.Host, schemaPath, http.StatusOK)
	if !strings.Contains(body, contentPath) || strings.Contains(body, "/studio/") {
		t.Fatal("unexpected public schema")
	}
	check(t, client, origin, studioHost, schemaPath, http.StatusMisdirectedRequest)
	check(t, client, origin, origin.Host, sessionPath, http.StatusNotFound)
}

func TestSeparateListeners(t *testing.T) {
	path := socketPath(t)
	t.Setenv(socketEnv, path)
	t.Setenv(authorityEnv, studioHost)
	origin := start(t, path)
	file, err := os.Lstat(path)
	if err != nil || file.Mode() != os.ModeSocket|0600 {
		t.Fatal("expected a private Studio socket")
	}
	public := &http.Client{Transport: &http.Transport{}, Timeout: 3 * time.Second}
	defer public.CloseIdleConnections()
	private := &http.Client{
		Timeout: 3 * time.Second,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", path)
			},
		},
	}
	defer private.CloseIdleConnections()
	check(t, public, origin, studioHost, schemaPath, http.StatusMisdirectedRequest)
	check(t, public, origin, origin.Host, sessionPath, http.StatusNotFound)
	check(t, private, origin, origin.Host, schemaPath, http.StatusMisdirectedRequest)
	check(t, private, origin, "studio.localhost", schemaPath, http.StatusMisdirectedRequest)
	check(t, private, origin, studioHost, contentPath+"articles/wiosna", http.StatusNotFound)
	body := check(t, private, origin, studioHost, schemaPath, http.StatusOK)
	if !strings.Contains(body, sessionPath) || strings.Contains(body, contentPath) {
		t.Fatal("unexpected Studio schema")
	}
	for _, host := range []struct {
		client *http.Client
		name   string
	}{{public, origin.Host}, {private, studioHost}} {
		page := check(t, host.client, origin, host.name, "/docs", http.StatusOK)
		if !strings.Contains(page, "/swagger-ui-bundle.js") || strings.Contains(page, "https://") {
			t.Error("expected local Swagger UI")
		}
	}
}

func TestInvalidDatabaseConfiguration(t *testing.T) {
	const marker = "invalid-port-marker"
	t.Setenv("PGSERVICE", "")
	t.Setenv("PGHOST", t.TempDir())
	t.Setenv("PGPORT", marker)
	for _, args := range [][]string{nil, {"migrate"}, {"seed-studio"}, {marker}} {
		err := run(t.Context(), args)
		if err == nil || strings.Contains(err.Error(), marker) {
			t.Error("expected failure without echoing configuration or arguments")
		}
	}
}

func TestListenerFailureStopsPeer(t *testing.T) {
	path := socketPath(t)
	peer, err := studioListener(path, studioHost)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = peer.Close() }()
	broken, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	if err := broken.Close(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	err = serveSites(ctx, []site{
		newSite(broken, broken.Addr().String(), http.NotFoundHandler()),
		newSite(peer, studioHost, http.NotFoundHandler()),
	})
	if ctx.Err() != nil || !errors.Is(err, net.ErrClosed) {
		t.Fatal("expected immediate termination after listener failure")
	}
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		t.Error("Studio listener still open")
	}
}

func TestStudioConfiguration(t *testing.T) {
	path := socketPath(t)
	for _, authority := range []string{
		"", "localhost:443", "studio.localhost:0", "studio.localhost:65536",
		"studio.localhost:0443", "[studio.localhost]:443",
	} {
		if listener, err := studioListener(path, authority); err == nil {
			_ = listener.Close()
			t.Error("accepted invalid Studio authority")
		}
	}
	if listener, err := studioListener("", studioHost); err == nil {
		_ = listener.Close()
		t.Error("accepted empty socket")
	}
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if listener, err := studioListener(path, studioHost); err == nil {
		_ = listener.Close()
		t.Error("overwrote existing file")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
}

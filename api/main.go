package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/AshyWIngs/orimset/api/admin"
	"github.com/AshyWIngs/orimset/api/migrations"
	"github.com/AshyWIngs/orimset/api/public/content"
	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, os.Args[1:]); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context, args []string) error {
	switch {
	case len(args) == 0:
		return serve(ctx, os.Stdout)
	case len(args) == 1 && args[0] == "migrate":
		err := migrations.Up(ctx)
		if errors.Is(err, migrations.ErrIncompatible) {
			return migrations.ErrIncompatible
		}
		if err != nil {
			return errors.New("database migration failed")
		}
	case len(args) == 1 && args[0] == "seed-studio":
		if admin.Seed(ctx) != nil {
			return errors.New("cannot seed Studio")
		}
	default:
		return errors.New("usage: api [migrate|seed-studio]")
	}
	return nil
}

const (
	socketEnv    = "STUDIO_SOCKET"
	authorityEnv = "STUDIO_AUTHORITY"
)

func serve(ctx context.Context, output io.Writer) error {
	db, err := pgxpool.New(ctx, "user=content_reader")
	if err != nil {
		return errors.New("invalid database configuration")
	}
	defer db.Close()

	public, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer func() { _ = public.Close() }()
	address := public.Addr().String()
	sites := []site{newSite(public, address, content.Handler(db))}

	socket, hasSocket := os.LookupEnv(socketEnv)
	authority, hasAuthority := os.LookupEnv(authorityEnv)
	if hasSocket || hasAuthority {
		studio, err := studioListener(socket, authority)
		if err != nil {
			return err
		}
		defer func() { _ = studio.Close() }()
		private, err := pgxpool.New(ctx, "user=studio_api")
		if err != nil {
			return errors.New("invalid Studio database configuration")
		}
		defer private.Close()
		sites = append(sites, newSite(studio, authority, admin.Handler(private, authority)))
	}
	origin := url.URL{Scheme: "http", Host: address}
	if _, err := fmt.Fprintln(output, origin.String()); err != nil {
		return err
	}
	return serveSites(ctx, sites)
}

func validAuthority(authority string) bool {
	port, ok := strings.CutPrefix(authority, "studio.localhost:")
	number, err := strconv.ParseUint(port, 10, 16)
	return ok && err == nil && number > 0 && port == strconv.FormatUint(number, 10)
}

func studioListener(path, authority string) (net.Listener, error) {
	if !validAuthority(authority) {
		return nil, errors.New("expected STUDIO_AUTHORITY=studio.localhost:PORT")
	}
	// Only the API and its same-user proxy may reach the socket, including
	// the interval between bind and chmod. Never remove an existing entry.
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return nil, errors.New("expected an absolute STUDIO_SOCKET path")
	}
	dir, err := os.Lstat(filepath.Dir(path))
	if err != nil || !dir.IsDir() || dir.Mode().Perm() != 0700 ||
		int64(dir.Sys().(*syscall.Stat_t).Uid) != int64(os.Geteuid()) {
		return nil, errors.New("STUDIO_SOCKET requires a private directory owned by the API user")
	}
	socket, err := net.Listen("unix", path)
	if err != nil {
		return nil, errors.New("cannot bind STUDIO_SOCKET")
	}
	if err := os.Chmod(path, 0600); err != nil {
		_ = socket.Close()
		return nil, errors.New("cannot restrict STUDIO_SOCKET permissions")
	}
	return socket, nil
}

type site struct {
	listener net.Listener
	server   *http.Server
}

func newSite(listener net.Listener, authority string, handler http.Handler) site {
	return site{listener, &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Host != authority {
				w.WriteHeader(http.StatusMisdirectedRequest)
				return
			}
			handler.ServeHTTP(w, r)
		}),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
		WriteTimeout: 10 * time.Second, IdleTimeout: 30 * time.Second,
	}}
}

func serveSites(ctx context.Context, sites []site) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	results := make(chan error, 2*len(sites))
	for _, s := range sites {
		s.server.BaseContext = func(net.Listener) context.Context { return ctx }
		go func() {
			err := s.server.Serve(s.listener)
			cancel()
			if errors.Is(err, http.ErrServerClosed) {
				err = nil
			}
			results <- err
		}()
	}
	// Stop accepting on both listeners before waiting for either one to drain.
	<-ctx.Done()
	// Draining needs its own deadline after the listener context is canceled.
	shutdown, stop := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer stop()
	for _, s := range sites {
		go func() {
			err := s.server.Shutdown(shutdown)
			if err != nil {
				_ = s.server.Close()
			}
			results <- err
		}()
	}
	var err error
	for range 2 * len(sites) {
		err = errors.Join(err, <-results)
	}
	return err
}

package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/AshyWIngs/orimset/api/migrations"
	"github.com/AshyWIngs/orimset/api/public/content"
	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if len(os.Args) == 2 && os.Args[1] == "migrate" {
		if err := migrations.Up(ctx); err != nil {
			log.Fatal("Database migration failed: ", err)
		}
		return
	}
	if err := serve(ctx); err != nil {
		log.Fatal(err)
	}
}

func serve(ctx context.Context) error {
	db, err := pgxpool.New(ctx, "user=content_reader")
	if err != nil {
		return errors.New("invalid database configuration")
	}
	defer db.Close()

	handler := content.Handler(db)

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	server := &http.Server{
		Handler: handler, ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 10 * time.Second,
		IdleTimeout: 30 * time.Second,
	}
	go func() {
		<-ctx.Done()
		_ = server.Close()
	}()
	origin := url.URL{Scheme: "http", Host: listener.Addr().String()}
	fmt.Println(origin.String())
	if err = server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

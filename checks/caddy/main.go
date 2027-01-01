// Command caddy builds the local HTTPS proxy with only the required modules.
package main

import (
	caddycmd "github.com/caddyserver/caddy/v2/cmd"

	// Register the Caddyfile adapter, TLS and HTTP reverse proxy handlers.
	_ "github.com/caddyserver/caddy/v2/caddyconfig/httpcaddyfile"
	_ "github.com/caddyserver/caddy/v2/modules/caddyevents"
	_ "github.com/caddyserver/caddy/v2/modules/caddyhttp/reverseproxy"
	_ "github.com/caddyserver/caddy/v2/modules/caddytls"
)

func main() { caddycmd.Main() }

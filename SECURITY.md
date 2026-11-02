# Security — devflow self-host

## Threat model

devflow is a single-user, local dashboard for your own repos. By default it binds to `127.0.0.1:4747` (loopback only). This is intentional:

- No authentication built in. Anyone who can reach the HTTP port can read overview, trigger merges, deploys, closes, and write config.
- Treat the dashboard like `gh` on your laptop: trusted local user, untrusted network.

## Loopback-only default

`config.serve.host` defaults to `127.0.0.1`. `validateConfig` allows `0.0.0.0` only when you explicitly set it via:

- `config.json` → `"serve": {"host":"0.0.0.0","port":4747}`
- or `DEVFLOW_HOST=0.0.0.0 DEVFLOW_PORT=4747 devflow serve`
- or `devflow serve --host 0.0.0.0 --port 4747`

On a shared host / VPS, keep `127.0.0.1` and put a reverse proxy in front.

## Reverse proxy auth pattern (recommended for VPS)

Use your existing proxy (Caddy, Nginx, Traefik) to terminate TLS and gate access.

Example — Caddy:

```caddy
devflow.example.com {
    reverse_proxy 127.0.0.1:4747
    basicauth {
        you $2a$14$...
    }
}
```

Nginx:

```nginx
server {
    listen 443 ssl;
    server_name devflow.example.com;
    location / {
        auth_basic "devflow";
        auth_basic_user_file /etc/nginx/.htpasswd;
        proxy_pass http://127.0.0.1:4747;
        proxy_set_header Host $host;
    }
}
```

No `DEVFLOW_TOKEN` in B. If you need token auth, add it in the proxy layer (e.g. `Authorization: Bearer …` + `forward_auth`) until C lands `DEVFLOW_TOKEN`.

## Config and secrets

- `notify.webhook.headers.Authorization` is allowed but discouraged. Prefer a wrapper script that reads a secret from env (`notify` `command`/`exec` can expand env via shell) rather than storing tokens in plain `config.json` (which is `0600` but still on disk).
- `deploy.ssh` uses your local `ssh` agent/config — no secrets in devflow config.
- `notify.command` is shell (`bash -c`). We recommend `exec` over `command` to avoid injection; docs warn accordingly.

## Network

- Dashboard fetches `/api/overview` which shells out to `gh`/`glab`/`detail` and `git`. It does not expose raw shell.
- `/api/health` is unauthenticated by design; use proxy ACLs if you need to hide it.

## Reporting

If you find a bypass that exposes loopback to network without `--host`, open an issue. No bounty, but we’ll fix fast.

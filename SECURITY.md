# Security — grom self-host

## Threat model

grom is a single-user dashboard for your own repos. By default it binds to `127.0.0.1:4747` (loopback only). This is intentional:

- With no token set, anyone who can reach the HTTP port can read overview, trigger merges, deploys, closes, and write config.
- Treat it like `gh` on your laptop: trusted local user, untrusted network.
- When `GROM_TOKEN` / `serve.token` is set, all routes except `GET /api/health` require authentication.

## Loopback-only default

`config.serve.host` defaults to `127.0.0.1`. `validateConfig` allows `0.0.0.0` only when you explicitly set it via:

- `config.json` → `"serve": {"host":"0.0.0.0","port":4747}`
- or `GROM_HOST=0.0.0.0 GROM_PORT=4747 grom serve`
- or `grom serve --host 0.0.0.0 --port 4747`

On a shared host / VPS, keep `127.0.0.1` behind a reverse proxy, or bind `0.0.0.0` with `GROM_TOKEN`.

## Autonomy / autopilot deploys

Autonomy profiles can chain autofix → merge → close → batch deploy without a human in the middle. Deploy is double opt-in: the repo (or defaults) must be `autonomy: "autopilot"` **and** each deploy target needs `"auto": true` (`deploy.auto` or `deployByEnv[env].auto`). Everything else stays manual; `observe` is the explicit hold and `assist` (default) stops after close + worktree cleanup. Batch deploys only run when the repo is quiet and cool down 5 min after a failure. `POST /api/deploy {repo, pending:true}` and `grom deploy --pending` flush pending batches by hand.

## Token auth (C)

Single shared token. Suitable for a personal VPS / homelab behind one TLS proxy.

- Source: `GROM_TOKEN` env var wins over `config.json` `serve.token`. If both are set, file token is ignored and a warning is logged — prefer env.
- Generate: `openssl rand -hex 32` (64 hex chars — must be ≥16).
- File storage: `serve.token` in `~/.config/grom/config.json` is `0600` but still on disk. Prefer env and rotate by restarting `grom serve`.
- Validation: `validateConfig` rejects `serve.token` shorter than 16 chars. `grom doctor` warns when token comes from file.
- Rotation: set new `GROM_TOKEN` and `grom serve restart`. Cookies expire in 30 days (`grom_token`).

### How auth works

- Middleware checks `Authorization: Bearer <token>` or `grom_token` cookie (HttpOnly, SameSite=Lax, Path=/, Secure when `X-Forwarded-Proto: https`).
- `POST /api/auth/login` with `Authorization: Bearer <token>` sets the cookie (`Max-Age=30d`). `POST /api/auth/logout` clears it.
- Dashboard: when `GET /api/health` reports `{auth:true}`, a 🔒 banner appears. Login does `fetch('/api/auth/login', {headers:{Authorization:'Bearer '+token}})` then relies on `credentials: 'same-origin'` (cookie automatically sent). No token in `localStorage`.
- CLI / `curl`: `curl -H "Authorization: Bearer $TOKEN" http://host/api/overview` or login to get cookie: `curl -c jar -H "Authorization: Bearer $TOKEN" http://host/api/auth/login` then `curl -b jar http://host/api/overview`.

### Loopback bypass (direct only)

When a token is set, requests from loopback (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`) **without** any `X-Forwarded-For` or `X-Forwarded-Proto` header bypass auth. This lets local `grom` CLI and `grom doctor` work without a token.

Any proxy header present disables the bypass — so `nginx → 127.0.0.1:4747` on the same box still requires a token. Forging `X-Forwarded-For` from localhost only makes the check stricter, never looser.

Your proxy MUST send at least one `X-Forwarded-*` header on every request. A proxy on the same box that strips them (or a minimal `reverse_proxy` without `header_up`) looks exactly like direct local access and silently bypasses auth for the whole internet. Never configure `header_up -X-Forwarded-*` / `header_up -*`.

- Direct `curl http://127.0.0.1:4747/api/overview` → 200 (bypass).
- Proxied `curl -H "X-Forwarded-For: 1.2.3.4" http://127.0.0.1:4747/api/overview` → 401 without token, 200 with `Authorization` or cookie.

`/api/health` is always open (load-balancer checks) and returns `{ok:true, version, auth: !!token}`.

### Proxy notes

- `X-Forwarded-For` is logged but never trusted for bypass (except to *disable* bypass). `X-Forwarded-Proto` controls `Secure` on the cookie.
- Do not forward client `Authorization` unless the client provided the correct `GROM_TOKEN`.

## Reverse proxy pattern

Use your proxy to terminate TLS and forward to `127.0.0.1:4747` with `X-Forwarded-*`.

Caddy with grom token (proxy forwards transparently, grom checks token itself).
Caddy sets `X-Forwarded-For` by default — the explicit `header_up` below
pins that behavior so a future default change or a stripped config can't
silently re-enable the loopback bypass:

```caddy
grom.example.com {
    reverse_proxy 127.0.0.1:4747 {
        header_up X-Forwarded-For {remote_host}
        header_up X-Forwarded-Proto {scheme}
    }
}
# client: curl -H "Authorization: Bearer $GROM_TOKEN" https://grom.example.com/api/overview
# verify the bypass is closed: curl https://grom.example.com/api/overview → 401 without a token
```

Optional extra basic-auth at the proxy (defense in depth):

```caddy
grom.example.com {
    basicauth {
        you $2a$14$...
    }
    reverse_proxy 127.0.0.1:4747 {
        header_up X-Forwarded-For {remote_host}
        header_up X-Forwarded-Proto {scheme}
    }
}
```

Nginx:

```nginx
server {
    listen 443 ssl;
    server_name grom.example.com;
    location / {
        proxy_pass http://127.0.0.1:4747;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Docker: set `GROM_TOKEN` in `docker-compose.yml` (see `docker-compose.example.yml`).

## Config and secrets

- `notify.webhook.headers.Authorization` is allowed but discouraged. Prefer a wrapper script that reads a secret from env rather than storing tokens in plain `config.json`. Only `notify` `type: command` expands env via shell; `type: exec` passes argv directly with no shell.
- `deploy.ssh` uses your local `ssh` agent/config — no secrets in grom config.
- `notify` `type: command` runs `bash -c` with `{title}`/`{message}`/etc. expanded raw. Those fields come from untrusted input (bug/PR titles), so a crafted title can inject shell even when `config.json` itself is trusted. Prefer `type: exec` (argv array, no shell) or `type: script`. Treat `config.json` as trusted input regardless: anyone who can write it gets RCE via `command`/`exec`/`script` — keep it `0600` and never group/world-writable.
- `FORGEJO_TOKEN` / `GITEA_TOKEN` (alias) for Forgejo/Gitea API. Same `0600` file warning applies if you store it in config — prefer env.

## Forgejo / Gitea

- `hosts` → `forgejo` (or `gitea` alias normalized to `forgejo`): `{"git.myco.com":"forgejo", "codeberg.org":"forgejo"}`.
- API: `https://<host>/api/v1/repos/:owner/:repo/...` with `Authorization: token <FORGEJO_TOKEN>`. No hard-coded hosts.
- Bugs and PRs are mapped to the same `bug`/`pr` shapes as GitHub (priorities via labels, `security` label).

## Network

- Dashboard fetches `/api/overview` which shells out to `gh`/`glab`/`detail` and `git`. It does not expose raw shell.
- All responses include `X-Content-Type-Options: nosniff`.
- `/api/health` is unauthenticated by design; use proxy ACLs if you need to hide it.

## Reporting

If you find a bypass that exposes loopback to network without `--host` or token, open an issue. No bounty, but we’ll fix fast.

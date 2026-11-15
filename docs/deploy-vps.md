# Deploying the backend to a VPS

`docker-compose.yml` runs the backend on one Linux host (a Hostinger KVM VPS, or any
server with Docker). The database is Neon; nothing stateful runs on the VPS except
heal worktrees and Caddy's certificates.

| Service   | What it does                                                                 |
| --------- | ---------------------------------------------------------------------------- |
| `migrate` | Applies the Drizzle migrations to Neon, then exits. The others wait for it.  |
| `api`     | The HTTP API on port 8787, inside the Compose network only.                  |
| `worker`  | Runs heals. Starts sandbox containers through the host's Docker daemon.      |
| `caddy`   | HTTPS on 80/443 for `ADAMANT_DOMAIN`, with a certificate from Let's Encrypt. |

All three server services use one image, built from the `Dockerfile` at the repo root.

## 1. The server

Use an Ubuntu 24.04 VPS with at least 2 vCPU and 8 GB RAM. Each heal runs the target
repository's install and tests in its own container, so memory goes with
`ADAMANT_WORKER_CONCURRENCY`.

```sh
curl -fsSL https://get.docker.com | sh
sudo mkdir -p /var/lib/adamant/workspaces
sudo ufw allow OpenSSH && sudo ufw allow 80 && sudo ufw allow 443 && sudo ufw enable
```

Point a DNS A record (for example `api.example.com`) at the VPS's IP before the first start;
Caddy needs it to get the certificate.

## 2. Configuration

The repository is private, so the server reads it with a read-only deploy key:

```sh
ssh-keygen -t ed25519 -N '' -f ~/.ssh/adamant_deploy -C "adamant-vps"
cat ~/.ssh/adamant_deploy.pub   # add in GitHub: repo Settings → Deploy keys (read access only)
cat >> ~/.ssh/config <<'CONF'
Host github.com
  IdentityFile ~/.ssh/adamant_deploy
  IdentitiesOnly yes
CONF

git clone git@github.com:vaishcodescape/adamant.git ~/adamant && cd ~/adamant
cp .env.example .env
chmod 600 .env
```

Fill in `.env`:

- `NEON_DATABASE_URL`: the pooled connection string from the Neon console. The direct
  one, needed for LISTEN and migrations, is derived by dropping `-pooler` from the host.
- `ADAMANT_DOMAIN`: the hostname from step 1. Compose builds the OAuth callback URLs from it,
  so `GITHUB_OAUTH_REDIRECT_URI` and `GOOGLE_OAUTH_REDIRECT_URI` in `.env` are ignored.
- `GITHUB_WEBHOOK_SECRET`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (one line, `\n`
  escapes), `GITHUB_APP_SLUG`, `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`.
- A model key: `OPENAI_API_KEY` and/or `ANTHROPIC_API_KEY`. The image has no Codex,
  Claude or Cursor CLI, so subscription logins are not available on the server.

`ADAMANT_WEBHOOK_PROXY_URL` is ignored: GitHub calls the server directly.

## 3. The GitHub App

In the App's settings (General):

- **Webhook URL**: `https://<ADAMANT_DOMAIN>/webhooks/github`
- **Callback URL**: `https://<ADAMANT_DOMAIN>/auth/github/callback`

## 4. Deploy

```sh
cd ~/adamant
deploy/deploy.sh
```

The script fetches `origin/main`, builds `adamant-server:<commit>`, runs the migrations,
restarts `api`, `worker` and `caddy`, and waits for the API's health check. If the new
release does not come up healthy, it starts the previous image again and exits non-zero.
The first deploy has no previous image, so a failure there just stops.

Check it from outside:

```sh
curl https://<ADAMANT_DOMAIN>/health
docker compose ps                 # api: healthy; worker, caddy: running
docker compose logs -f api worker
```

## Updating and rolling back

```sh
deploy/deploy.sh                  # the latest origin/main
deploy/deploy.sh <branch|tag|sha> # a specific commit
deploy/deploy.sh --current        # rebuild what is checked out (after editing nothing but .env)
deploy/deploy.sh --rollback       # back to the image deployed before this one
```

Only one deploy runs at a time. The script keeps the deployed image and the one before it,
and records them in `.adamant/`. Migrations only go forward: a rollback runs the older
code against the newer schema, so every migration has to keep working with the code
before it.

After editing `.env`, run `deploy/deploy.sh --current` (or `docker compose up -d`) so the
containers pick it up.

## Notes

- The worker runs as root and mounts `/var/run/docker.sock`. Access to that socket is root
  on the host, so keep the VPS for Adamant alone.
- `/var/lib/adamant/workspaces` must stay the same path in the container and on the host:
  the host's Docker daemon mounts it into each sandbox container.
- Install caches live under the workspaces folder (`.cache`) and are pruned after 14 days
  unused.

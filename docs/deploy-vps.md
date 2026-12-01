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

## Continuous deployment

The CD workflow (`.github/workflows/deploy.yaml`, named **CD** in the Actions tab) deploys
automatically. It is its own workflow, not a job of CI. When CI passes on a push to `main`,
it reads the commit the server is running (`.adamant/deployed-image`) and, if anything the
backend is built from changed since then (`server/`, `packages/contract/`, the `Dockerfile`,
`docker-compose.yml`, `deploy/`, the lockfile and workspace manifests), runs
`deploy/deploy.sh <sha>` on the VPS over SSH. Pushes that touch only the desktop app, docs or
tests do not restart anything. A failed deploy rolls back on the server as above and fails the
workflow run.

Pull requests do not deploy. They run one successful check, "CD (deploy runs on main)", so
the pipeline is on the pull request instead of disappearing. The deploy itself still waits
for CI to succeed on a push to this repository's `main`.

A deploy that changes `server/db/drizzle` (a new migration) waits for approval on the
`production-migrations` environment before it runs: a rollback restores the previous image
but not the previous schema, so check that the migration is additive (expand now, drop the old
column in a later release). Everything else deploys without waiting. While a deploy waits, the
ones after it queue behind it, so approve or reject it promptly.

Deploys are meant to go unnoticed by users. Caddy holds and retries requests for up to 30 s
while the `api` container is replaced, and the worker gets 15 minutes (`stop_grace_period`)
to finish the heals it is running before it is stopped; queued jobs wait in Postgres for the
new worker. Big features should ship dark (merged but switched off) so `main` stays
deployable.

To ship a fix from somewhere other than `main`, run the workflow by hand (Actions → CD →
Run workflow, or `gh workflow run deploy.yaml -f ref=<branch|tag|sha>`). A manual run always
deploys and does not wait for CI. The next green push to `main` deploys `main` again.

One-time setup. On the VPS, as the user that owns `~/adamant` (it must be able to run
`docker`, so root or a member of the `docker` group):

```sh
ssh-keygen -t ed25519 -N '' -f ~/.ssh/adamant_ci -C "adamant-ci"
cat ~/.ssh/adamant_ci.pub >> ~/.ssh/authorized_keys
cat ~/.ssh/adamant_ci          # the private key, for DEPLOY_SSH_KEY below; then delete it
```

Then, from a machine with `gh`, create the `production` environment and its settings
(`ssh-keyscan` output is the host key the runner pins; check it against the VPS's
`/etc/ssh/ssh_host_ed25519_key.pub`):

```sh
gh api -X PUT repos/{owner}/{repo}/environments/production
gh secret set DEPLOY_SSH_KEY --env production < adamant_ci
ssh-keyscan -t ed25519 <vps-host> | gh secret set DEPLOY_SSH_KNOWN_HOSTS --env production
gh variable set DEPLOY_HOST --env production --body <vps-host>
gh variable set DEPLOY_USER --env production --body <user>
gh variable set DEPLOY_HEALTH_URL --env production --body https://<ADAMANT_DOMAIN>/health
# Optional: DEPLOY_PORT (default 22), DEPLOY_PATH (default ~/adamant)
```

Create the approval gate for migrations and add yourself (or the team) as a required
reviewer. It needs no secrets; the deploy itself still runs on `production`:

```sh
gh api -X PUT repos/{owner}/{repo}/environments/production-migrations \
  -F "reviewers[][type]=User" -F "reviewers[][id]=$(gh api user -q .id)"
```

Leave `production` without reviewers, or every deploy waits, fixes included.

## Notes

- The worker runs as root and mounts `/var/run/docker.sock`. Access to that socket is root
  on the host, so keep the VPS for Adamant alone.
- `/var/lib/adamant/workspaces` must stay the same path in the container and on the host:
  the host's Docker daemon mounts it into each sandbox container.
- Install caches live under the workspaces folder (`.cache`) and are pruned after 14 days
  unused.

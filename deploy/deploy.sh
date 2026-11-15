#!/usr/bin/env bash
# Deploys the backend on this server (run it from the repository checkout on the VPS).
#
#   deploy/deploy.sh                       deploy origin/main
#   deploy/deploy.sh <ref>                 deploy a branch, tag or commit
#   deploy/deploy.sh --current             rebuild and restart what is checked out, no fetch
#   deploy/deploy.sh --rollback            go back to the image deployed before this one
#
# Each commit gets its own image, adamant-server:<sha>. The script runs the migrations,
# restarts the API and worker on the new image, and waits for the API to be healthy.
# If it is not, the previous image is started again. Migrations are not undone, so a
# deploy must stay compatible with the code before it.
#
# Environment:
#   ADAMANT_DEPLOY_HEALTH_TIMEOUT   seconds to wait for a healthy API (default 120)
#   ADAMANT_DEPLOY_REMOTE           git remote to fetch from (default origin)

set -euo pipefail

STATE_DIR=.adamant
CURRENT_FILE="$STATE_DIR/deployed-image"
PREVIOUS_FILE="$STATE_DIR/previous-image"
IMAGE_REPO=adamant-server
WORKSPACE_ROOT=/var/lib/adamant/workspaces
HEALTH_TIMEOUT="${ADAMANT_DEPLOY_HEALTH_TIMEOUT:-120}"
REMOTE="${ADAMANT_DEPLOY_REMOTE:-origin}"

log() { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
die() {
  printf '\033[31mdeploy failed:\033[0m %s\n' "$*" >&2
  exit 1
}

compose() {
  local image="$1"
  shift
  ADAMANT_IMAGE="$image" docker compose "$@"
}

env_value() {
  # The last assignment of $1 in .env, without surrounding quotes.
  sed -n "s/^$1=//p" .env | tail -n 1 | sed -e 's/^["'\'']//' -e 's/["'\'']$//'
}

preflight() {
  command -v docker >/dev/null || die "docker is not installed"
  docker compose version >/dev/null 2>&1 || die "the docker compose plugin is not installed"
  docker info >/dev/null 2>&1 || die "cannot reach the Docker daemon (run as root or a docker group member)"
  [[ -f .env ]] || die ".env is missing; copy .env.example and fill it in (docs/deploy-vps.md)"
  [[ -d "$WORKSPACE_ROOT" ]] || die "$WORKSPACE_ROOT is missing; create it with: sudo mkdir -p $WORKSPACE_ROOT"

  local missing=()
  [[ -n "$(env_value NEON_DATABASE_URL)$(env_value DATABASE_URL)" ]] || missing+=(NEON_DATABASE_URL)
  local name
  for name in ADAMANT_DOMAIN GITHUB_WEBHOOK_SECRET GITHUB_APP_ID GITHUB_APP_PRIVATE_KEY; do
    [[ -n "$(env_value "$name")" ]] || missing+=("$name")
  done
  ((${#missing[@]} == 0)) || die "set these in .env: ${missing[*]}"
}

checkout() {
  local ref="$1"
  if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
    die "the checkout has local changes; commit, stash or discard them first"
  fi
  log "Fetching $REMOTE"
  git fetch --prune --tags "$REMOTE"
  # A bare branch name means the remote's branch, not a stale local one.
  if git rev-parse --verify --quiet "refs/remotes/$REMOTE/$ref" >/dev/null; then
    ref="$REMOTE/$ref"
  fi
  git rev-parse --verify --quiet "$ref^{commit}" >/dev/null || die "unknown ref: $ref"
  log "Checking out $ref ($(git rev-parse --short=12 "$ref^{commit}"))"
  git checkout --quiet --detach "$ref"
}

build() {
  local image="$1"
  if docker image inspect "$image" >/dev/null 2>&1; then
    log "Image $image already built"
  else
    log "Building $image"
    docker build --pull -t "$image" .
  fi
}

container_of() {
  compose "$1" ps -q "$2"
}

wait_healthy() {
  local image="$1" deadline=$((SECONDS + HEALTH_TIMEOUT)) id status
  log "Waiting up to ${HEALTH_TIMEOUT}s for the API to be healthy"
  while ((SECONDS < deadline)); do
    id="$(container_of "$image" api)"
    status="$([[ -n "$id" ]] && docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null || echo starting)"
    case "$status" in
      healthy) break ;;
      unhealthy) return 1 ;;
    esac
    sleep 3
  done
  [[ "$status" == healthy ]] || return 1

  # The worker has no health check: it must be running and not restarting.
  id="$(container_of "$image" worker)"
  [[ -n "$id" ]] || return 1
  sleep 5
  [[ "$(docker inspect -f '{{.State.Running}} {{.State.Restarting}}' "$id")" == "true false" ]]
}

start() {
  local image="$1"
  # Called from an `if`, where set -e does not apply: every step returns its own failure.
  log "Running migrations"
  compose "$image" run --rm --no-deps migrate || return 1
  log "Starting api, worker and caddy on $image"
  compose "$image" up -d --no-build --remove-orphans api worker caddy || return 1
  reload_caddy "$image"
}

reload_caddy() {
  # Picks up Caddyfile changes without dropping connections. A bad Caddyfile keeps
  # the running config, so it only warns.
  compose "$1" exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null ||
    warn "caddy did not reload deploy/Caddyfile; it keeps its previous config"
}

show_logs() {
  compose "$1" logs --tail=40 migrate api worker >&2 || true
}

roll_back_to() {
  local previous="$1"
  if [[ -z "$previous" ]] || ! docker image inspect "$previous" >/dev/null 2>&1; then
    warn "no earlier image to roll back to"
    return 1
  fi
  warn "rolling back to $previous"
  compose "$previous" up -d --no-build --remove-orphans api worker caddy
  if wait_healthy "$previous"; then
    log "Rolled back to $previous"
  else
    warn "$previous is not healthy either"
  fi
}

record() {
  local image="$1" current
  current="$(cat "$CURRENT_FILE" 2>/dev/null || true)"
  if [[ -n "$current" && "$current" != "$image" ]]; then
    printf '%s\n' "$current" >"$PREVIOUS_FILE"
  fi
  printf '%s\n' "$image" >"$CURRENT_FILE"
}

prune() {
  # Keep the deployed image and the one before it; remove the other commit images.
  local keep_current keep_previous tag
  keep_current="$(cat "$CURRENT_FILE" 2>/dev/null || true)"
  keep_previous="$(cat "$PREVIOUS_FILE" 2>/dev/null || true)"
  while read -r tag; do
    [[ "$tag" == latest || "$tag" == "<none>" ]] && continue
    [[ "$IMAGE_REPO:$tag" == "$keep_current" || "$IMAGE_REPO:$tag" == "$keep_previous" ]] && continue
    docker image rm "$IMAGE_REPO:$tag" >/dev/null 2>&1 || true
  done < <(docker image ls "$IMAGE_REPO" --format '{{.Tag}}')
  docker image prune -f >/dev/null
}

check_public() {
  local domain
  domain="$(env_value ADAMANT_DOMAIN)"
  if command -v curl >/dev/null && ! curl -fsS --max-time 10 "https://$domain/health" >/dev/null; then
    warn "https://$domain/health did not answer; check DNS and 'docker compose logs caddy'"
  fi
}

deploy() {
  local mode="$1" ref="$2" image previous
  previous="$(cat "$CURRENT_FILE" 2>/dev/null || true)"

  [[ "$mode" == current ]] || checkout "$ref"
  image="$IMAGE_REPO:$(git rev-parse --short=12 HEAD)"
  build "$image"

  if ! start "$image" || ! wait_healthy "$image"; then
    show_logs "$image"
    roll_back_to "$previous" || true
    # Leave the checkout on what is running, so `--current` and compose files match it.
    [[ -n "$previous" ]] && git checkout --quiet --detach "${previous#"$IMAGE_REPO":}" 2>/dev/null
    die "$image did not come up healthy"
  fi

  # `latest` moves only once a deploy is healthy: a plain `docker compose up` runs it.
  docker tag "$image" "$IMAGE_REPO:latest"
  record "$image"
  prune
  check_public
  log "Deployed $image"
}

rollback() {
  local current previous
  current="$(cat "$CURRENT_FILE" 2>/dev/null || true)"
  previous="$(cat "$PREVIOUS_FILE" 2>/dev/null || true)"
  [[ -n "$previous" ]] || die "no earlier deploy is recorded"
  docker image inspect "$previous" >/dev/null 2>&1 || die "$previous is no longer on this server"

  log "Rolling back from ${current:-unknown} to $previous"
  compose "$previous" up -d --no-build --remove-orphans api worker caddy
  if ! wait_healthy "$previous"; then
    show_logs "$previous"
    die "$previous did not come up healthy"
  fi
  docker tag "$previous" "$IMAGE_REPO:latest"
  printf '%s\n' "$previous" >"$CURRENT_FILE"
  [[ -n "$current" ]] && printf '%s\n' "$current" >"$PREVIOUS_FILE"
  git checkout --quiet --detach "${previous#"$IMAGE_REPO":}" 2>/dev/null ||
    warn "could not check out ${previous#"$IMAGE_REPO":}; the checkout still has the newer code"
  log "Rolled back to $previous (migrations are not undone)"
}

main() {
  cd "$(dirname "${BASH_SOURCE[0]}")/.."
  mkdir -p "$STATE_DIR"

  # One deploy at a time, including one started by CD while someone deploys by hand.
  exec 9>"$STATE_DIR/deploy.lock"
  if command -v flock >/dev/null; then
    flock -n 9 || die "another deploy is running"
  fi

  case "${1:-}" in
    -h | --help)
      sed -n '2,17p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      return
      ;;
    --rollback)
      preflight
      rollback
      ;;
    --current)
      preflight
      deploy current ""
      ;;
    *)
      preflight
      deploy fetch "${1:-main}"
      ;;
  esac
}

# The whole script is read before main runs, so checking out a commit that changes this
# file does not change the deploy already under way.
main "$@"
exit

#!/usr/bin/env bash
# Deploy or roll back Tally Forms on the server. Backs up first.
#   ./deploy/deploy.sh v0.1.0     deploy release branch release/v0.1.0
#   ./deploy/deploy.sh main       deploy the latest main (testing only)
set -euo pipefail
cd "$(dirname "$0")/.."

REF="${1:?Usage: ./deploy/deploy.sh vX.Y.Z}"
ENV_FILE=.env.prod
[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE (copy .env.example and fill it in)"; exit 1; }
# Only read the port; the file is for Docker Compose, not a shell script (values may contain spaces).
APP_PORT=$(grep -E '^APP_PORT=' "$ENV_FILE" | cut -d= -f2 | tr -d "\"' ")
COMPOSE=(docker compose --env-file "$ENV_FILE")

./deploy/backup.sh "before-$REF" || echo "No backup made (first install?)"

BRANCH="$REF"
[[ "$REF" == v* ]] && BRANCH="release/$REF"
git fetch --prune origin
git checkout -q --detach "origin/$BRANCH"
echo "Deploying $BRANCH ($(git rev-parse --short HEAD))"
# Baked into the image; on startup the app notes "Portal updated from vX to vY" in the audit log.
export APP_VERSION="$REF" APP_COMMIT="$(git rev-parse --short HEAD)"

"${COMPOSE[@]}" up -d --build
"${COMPOSE[@]}" image prune -f >/dev/null 2>&1 || true

for i in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:${APP_PORT:-8090}/api/health" >/dev/null; then
    echo "Tally Forms $REF is up."
    exit 0
  fi
  sleep 3
done
echo "App did not become healthy. Check: docker compose --env-file $ENV_FILE logs --tail 100 app"
exit 1

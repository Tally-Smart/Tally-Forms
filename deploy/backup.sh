#!/usr/bin/env bash
# Back up the database and the PDF/Excel files. Keeps 14 days.
#   ./deploy/backup.sh [label]
# Nightly (crontab -e):  45 2 * * * /opt/tally-forms/deploy/backup.sh nightly >> /var/log/tally-forms-backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."
LABEL="${1:-manual}"
DIR=/opt/tally-forms-backups
ENV_FILE=.env.prod
COMPOSE=(docker compose --env-file "$ENV_FILE")
mkdir -p "$DIR"
TS=$(date +%F-%H%M)

"${COMPOSE[@]}" ps --status running --services | grep -qx db || { echo "Database is not running"; exit 1; }
"${COMPOSE[@]}" exec -T db pg_dump -U forms forms | gzip > "$DIR/db-$TS-$LABEL.sql.gz"
"${COMPOSE[@]}" exec -T app tar -C /app/data -czf - . > "$DIR/files-$TS-$LABEL.tar.gz" 2>/dev/null || true
find "$DIR" -type f -mtime +14 -delete
echo "Backup written to $DIR (db-$TS-$LABEL.sql.gz)"

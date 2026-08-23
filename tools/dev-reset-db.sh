#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# PiLearn — wipe the local database back to a clean slate.
#
#   tools/dev-reset-db.sh              wipe accounts, guests, scores, progress
#   tools/dev-reset-db.sh --with-files also empty the MinIO bucket
#   tools/dev-reset-db.sh --yes        skip the confirmation prompt
#   tools/dev-reset-db.sh --help
#
# What it removes: every user account, every learner profile (account-owned AND
# guest), every uploaded score, its transcription, and all practice progress.
#
# What it keeps: the schema and Liquibase's changelog — so the backend does not
# have to re-run migrations — plus the reference tables (author, genre,
# genre_tree, youtube_rank) that are catalogue data rather than user data.
#
# What it cannot remove: there is no `guest_sessions` table. A guest is a
# `guest_session_id` column on score, user_profile and score_progress, so guests
# disappear with the rows that carry their id. The identifier also lives in the
# browser's local storage, under `pilearn.guestSession` — clear site data, or
# the next upload from that browser reattaches to an id nothing points at.
#
# DESTRUCTIVE, and there is no undo. It refuses to run against anything that is
# not a local container.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

CONTAINER="${DB_CONTAINER:-pilearn-postgres}"
DB_NAME="${DB_NAME:-pianoml}"
DB_USER="${DB_USERNAME:-pilearn}"
SCHEMA="${DB_SCHEMA:-pianoml}"
MINIO_CONTAINER="${MINIO_CONTAINER:-pilearn-minio}"
BUCKET="${STORAGE_BUCKET:-pilearn-media}"

WITH_FILES=0
ASSUME_YES=0

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*"; }
die()  { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --with-files) WITH_FILES=1 ;;
    --yes|-y)     ASSUME_YES=1 ;;
    --help|-h)    sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *)            die "Unknown option: $1 (try --help)" ;;
  esac
  shift
done

docker inspect "$CONTAINER" >/dev/null 2>&1 \
  || die "No container named '$CONTAINER'. Start the stack with tools/dev-up.sh first."

psql() { docker exec -i "$CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 "$@"; }

bold "Current contents of $SCHEMA:"
psql -c "
  SELECT 'accounts' AS what, count(*) FROM $SCHEMA.\"user\"
  UNION ALL SELECT 'learner profiles', count(*) FROM $SCHEMA.user_profile
  UNION ALL SELECT '  of which guests', count(*) FROM $SCHEMA.user_profile WHERE guest_session_id IS NOT NULL
  UNION ALL SELECT 'scores', count(*) FROM $SCHEMA.score
  UNION ALL SELECT '  of which guest uploads', count(*) FROM $SCHEMA.score WHERE guest_session_id IS NOT NULL
  UNION ALL SELECT 'transcriptions', count(*) FROM $SCHEMA.score_document
  UNION ALL SELECT 'progress checkpoints', count(*) FROM $SCHEMA.score_progress;"

if [[ $ASSUME_YES -eq 0 ]]; then
  warn "This deletes all of the above. There is no undo."
  read -r -p "Type 'wipe' to continue: " answer
  [[ "$answer" == "wipe" ]] || die "Aborted — nothing was changed."
fi

# One statement, so it is one transaction: a truncate that half-succeeded would
# leave score_document rows pointing at scores that no longer exist.
#
# CASCADE is named explicitly rather than relied on. score_progress and
# score_document cascade from score, and user_profile and score_progress from
# user — but user_play_count does NOT (its foreign keys are NO ACTION), and
# without listing it here the whole truncate fails on that reference.
psql -c "
  TRUNCATE TABLE
    $SCHEMA.score_progress,
    $SCHEMA.score_document,
    $SCHEMA.user_play_count,
    $SCHEMA.score,
    $SCHEMA.user_profile,
    $SCHEMA.\"user\"
  RESTART IDENTITY CASCADE;"

bold "Database wiped."

if [[ $WITH_FILES -eq 1 ]]; then
  # The rows are gone but the PDFs and rendered pages are not. Removing the
  # prefixes rather than the bucket keeps the bucket policy the backend expects.
  docker exec "$MINIO_CONTAINER" sh -c "rm -rf /data/$BUCKET/raw /data/$BUCKET/derived" \
    || warn "Could not clear /data/$BUCKET — remove it by hand if uploads reappear."
  bold "Uploaded files removed from $BUCKET."
else
  warn "Uploaded files are still in MinIO. Re-run with --with-files to remove them."
fi

cat <<'EOF'

One more step, in the browser: a guest identity lives in local storage and will
outlive this wipe. Clear site data for localhost:4200, or run this in the
console, so the next upload starts as a genuinely new visitor:

    localStorage.clear(); sessionStorage.clear(); location.reload();
EOF

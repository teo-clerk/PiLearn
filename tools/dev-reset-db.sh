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
# genre_tree, youtube_rank) that are catalogue data rather than user data. The
# seeded guest owner is deleted with everything else and immediately reinserted,
# because anonymous uploads cannot exist without it and Liquibase will not put it
# back on its own.
#
# It also clears the worker's job records in Redis, because uploads are deduplicated
# on the PDF's content hash and a surviving record points at artefacts that are gone.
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
REDIS_CONTAINER="${REDIS_CONTAINER:-pilearn-redis}"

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

# Put the guest owner back.
#
# `score.owner_id` is NOT NULL, so an anonymous upload needs an account to belong to,
# and Liquibase seeds exactly one for the purpose (changeset 022-guest-user, fixed id
# ...feed). Truncating `user` takes it with everything else — and Liquibase will not
# reinsert it, because its changelog still records the changeset as applied. The result
# is a stack that looks healthy and refuses every anonymous upload with
# "Guest access is unavailable because the guest account is missing", which is not what
# anyone expects from a command described as a clean slate.
#
# Idempotent, so this is also the repair for a database already wiped without it.
psql -c "
  INSERT INTO $SCHEMA.\"user\" (id, email, name, password, verified, roles)
  VALUES (
    '00000000-0000-0000-0000-00000000feed',
    'guest@pilearn.local',
    'Guest',
    '!GUEST-ACCOUNT-NO-LOGIN!',
    false,
    'GUEST')
  ON CONFLICT (id) DO NOTHING;"

bold "Database wiped, guest owner restored."

if [[ $WITH_FILES -eq 1 ]]; then
  # The rows are gone but the PDFs and rendered pages are not. Removing the
  # prefixes rather than the bucket keeps the bucket policy the backend expects.
  docker exec "$MINIO_CONTAINER" sh -c "rm -rf /data/$BUCKET/raw /data/$BUCKET/derived" \
    || warn "Could not clear /data/$BUCKET — remove it by hand if uploads reappear."
  bold "Uploaded files removed from $BUCKET."
else
  warn "Uploaded files are still in MinIO. Re-run with --with-files to remove them."
fi

# The worker's job records, which must go whenever the artefacts do.
#
# Uploads are deduplicated on the PDF's content hash: `pilearn:job:idem:<sha>` maps a
# file that has been seen before to the job that already processed it. Deleting the rows
# and the objects without clearing these leaves the hash pointing at a completed job
# whose document no longer exists — so re-uploading the same PDF after a wipe returns
# the old job id, the backend fetches its document, gets a 404, and marks the score
# FAILED. Permanently: every retry hits the same cached record. That is not a wipe, it
# is a score the app can never ingest again, and it cost an afternoon to find once.
if docker inspect "$REDIS_CONTAINER" >/dev/null 2>&1; then
  cleared=$(docker exec "$REDIS_CONTAINER" sh -c \
    "redis-cli --scan --pattern 'pilearn:job:*' | xargs -r redis-cli DEL" 2>/dev/null || echo 0)
  bold "Worker job records cleared (${cleared:-0} keys)."
else
  warn "No '$REDIS_CONTAINER' container. If a re-uploaded PDF fails immediately, its"
  warn "idempotency record survived: docker exec $REDIS_CONTAINER redis-cli FLUSHDB"
fi

cat <<'EOF'

One more step, in the browser: a guest identity lives in local storage and will
outlive this wipe. Clear site data for localhost:4200, or run this in the
console, so the next upload starts as a genuinely new visitor:

    localStorage.clear(); sessionStorage.clear(); location.reload();
EOF

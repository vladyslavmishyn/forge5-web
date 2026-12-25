#!/usr/bin/env bash
set -euo pipefail

# Disposable local PostgreSQL cluster: this never reads or writes an app database.
for tool in initdb pg_ctl pg_dump pg_restore psql createdb; do
  command -v "$tool" >/dev/null || { echo "Required PostgreSQL tool not found: $tool" >&2; exit 1; }
done

root=$(mktemp -d "${TMPDIR:-/tmp}/forge5-pg-drill.XXXXXX")
data="$root/data"
socket="$root/socket"
mkdir -m 700 "$socket"
port=${FORGE5_DRILL_PORT:-55439}
started=0
cleanup() {
  if [[ "$started" == 1 ]]; then pg_ctl -D "$data" -m immediate -w stop >/dev/null 2>&1 || true; fi
  rm -rf "$root"
}
trap cleanup EXIT INT TERM

unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS
export PGHOST="$socket" PGPORT="$port" PGUSER="$(id -un)" PGDATABASE=postgres
initdb -D "$data" --auth=trust --username="$PGUSER" >/dev/null
pg_ctl -D "$data" -l "$root/postgres.log" -o "-k $socket -p $port -c listen_addresses=''" -w start >/dev/null
started=1
createdb forge5_drill
export PGDATABASE=forge5_drill
for migration in server/migrations/[0-9][0-9][0-9]_*.sql; do
  psql -X -v ON_ERROR_STOP=1 -f "$migration" >/dev/null
done

# Representative registration and team association, using only synthetic data.
psql -X -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
INSERT INTO users (name,email,college,major,skills,accepted_ai_policy,accepted_waiver,email_verified_at)
VALUES ('Drill User','drill.user@example.test','Kenyon','Physics',ARRAY['electronics'],true,true,now());
INSERT INTO projects (title,blurb,fields,cap,created_by)
VALUES ('Drill Team','Synthetic recovery fixture',ARRAY['Physics','Computer Science'],2,1);
UPDATE users SET project_id=1,team_joined_at=now() WHERE id=1;
SQL

verify_fixture() {
  local label=$1
  local actual
  actual=$(psql -X -At -v ON_ERROR_STOP=1 -c \
    "SELECT u.name || '|' || u.email || '|' || u.college || '|' || u.major || '|' || array_to_string(u.skills, ',') || '|' || p.title || '|' || p.blurb || '|' || array_to_string(p.fields, ',') || '|' || p.cap FROM users u JOIN projects p ON p.id=u.project_id WHERE u.id=1 AND p.id=1")
  [[ "$actual" == 'Drill User|drill.user@example.test|Kenyon|Physics|electronics|Drill Team|Synthetic recovery fixture|Physics,Computer Science|2' ]] || {
    echo "$label verification failed: unexpected registration/team data: $actual" >&2; exit 1;
  }
  echo "$label verification passed: registration and team fields match"
}

verify_fixture "Before restart"
pg_ctl -D "$data" -m fast -w restart >/dev/null
verify_fixture "After restart"
pg_dump --format=custom --no-owner --file="$root/forge5.dump" forge5_drill
createdb forge5_restored
export PGDATABASE=forge5_restored
pg_restore --no-owner --exit-on-error --dbname=forge5_restored "$root/forge5.dump"
verify_fixture "After backup restore"

echo "Backup/restore drill passed (dump size: $(wc -c < "$root/forge5.dump") bytes)."

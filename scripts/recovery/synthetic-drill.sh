#!/usr/bin/env bash
# Disposable synthetic trust-on-private-Unix-socket drill. No network/database API.
set -Eeuo pipefail
umask 077
export LC_ALL=C
if [[ $(id -u) == 0 ]]; then
  echo "Run this drill as a non-root user." >&2
  exit 1
fi
for command in age age-keygen age-inspect initdb pg_ctl pg_dump pg_restore psql createdb python3; do
  command -v "$command" >/dev/null || { echo "Missing $command" >&2; exit 1; }
done

script_dir=$(cd -- "$(dirname -- "$0")" && pwd)
parent=$(mktemp -d "${TMPDIR:-/tmp}/arnite-drill.XXXXXX")
trap 'env -i PATH="$PATH" HOME="$parent" LC_ALL=C pg_ctl -D "$parent/pgdata" -m fast -w stop >/dev/null 2>&1 || true; rm -rf -- "$parent"' EXIT
mkdir "$parent/socket"
if (("${#parent}" > 75)) || [[ "$parent" == *"'"* || "$parent" == *","* || "$parent" == *" "* ]]; then
  echo "Choose a short, simple local TMPDIR path." >&2
  exit 1
fi
clean() { env -i PATH="$PATH" HOME="$parent" LC_ALL=C "$@"; }
port=25439
clean initdb -D "$parent/pgdata" -A trust -U arnite_fixture --no-locale -E UTF8 >/dev/null
# -h '' disables TCP; socket directory is owner-only.
clean pg_ctl -D "$parent/pgdata" -l "$parent/server.log" -o "-h '' -k $parent/socket -p $port" -w start >/dev/null
sock=(-h "$parent/socket" -p "$port" -U arnite_fixture)
clean createdb "${sock[@]}" arnite_fixture_source
# Exercise the exact pending rate-limit migration in another empty fixture DB.
clean createdb "${sock[@]}" arnite_fixture_rates
clean psql -X -v ON_ERROR_STOP=1 "${sock[@]}" arnite_fixture_rates -f "$script_dir/../../tests/db/write-rate-limits.sql" >/dev/null
echo "PostgreSQL rate regression passed with synthetic actors only."

clean createdb "${sock[@]}" arnite_fixture_restore
# Only this newly created, isolated target has its empty template public schema
# removed. RESTRICT aborts if it is not empty. Never do this on a hosted database.
clean psql -X -v ON_ERROR_STOP=1 "${sock[@]}" arnite_fixture_restore -c 'drop schema public restrict' >/dev/null
clean psql -X -v ON_ERROR_STOP=1 "${sock[@]}" arnite_fixture_source >/dev/null <<'SQL'
create role arnite_fixture_reader;
create schema arnite_private;
create schema arnite_newsletter;
create table public.articles (id integer primary key, title text not null);
insert into public.articles values (1, 'Synthetic published article');
create table arnite_private.controls (id integer primary key, label text not null);
insert into arnite_private.controls values (1, 'Synthetic private control');
alter table arnite_private.controls enable row level security;
revoke all on arnite_private.controls from public;
grant usage on schema arnite_private to arnite_fixture_reader;
grant select on arnite_private.controls to arnite_fixture_reader;
create table arnite_newsletter.status (id integer primary key, label text not null);
insert into arnite_newsletter.status values (1, 'Synthetic campaign');
create schema auth;
create table auth.only_in_source (marker integer primary key);
insert into auth.only_in_source values (1);
SQL
clean age-keygen -pq -o "$parent/identity" 2>/dev/null
recipient=$(clean age-keygen -y "$parent/identity")
cat >"$parent/service" <<EOF
[arnite-fixture]
host=$parent/socket
port=$port
dbname=arnite_fixture_source
user=arnite_fixture
sslmode=disable
EOF
touch "$parent/pass"
archive="$parent/arnite-fixture.dump.age"
backup=(python3 "$script_dir/arnite-backup.py" backup --service arnite-fixture
        --service-file "$parent/service" --pass-file "$parent/pass"
        --recipient "$recipient" --output "$archive")
verify=(python3 "$script_dir/arnite-backup.py" verify --identity-file "$parent/identity" --scratch "$parent" --encrypted-scratch)
[[ "$recipient" == age1pq1* ]]
clean "${backup[@]}"
clean age-inspect "$archive" | grep -Fx "This file uses post-quantum encryption."
# Classical recipients and malformed hybrid recipients cannot produce a new archive.
clean age-keygen -o "$parent/legacy-identity" 2>/dev/null
legacy_recipient=$(clean age-keygen -y "$parent/legacy-identity")
[[ "$legacy_recipient" == age1* && "$legacy_recipient" != age1pq1* ]]
for bad in "$legacy_recipient" "age1pq1invalid"; do
  if clean "${backup[@]}" --recipient "$bad" --output "$parent/rejected.dump.age" >/dev/null 2>&1; then
    echo "Non-hybrid or malformed recipient accepted" >&2; exit 1
  fi
  [[ ! -e "$parent/rejected.dump.age" ]]
done
# Existing legacy-format archives remain recoverable only via explicit flag.
clean pg_dump --format=custom --no-owner --schema=public "${sock[@]}" arnite_fixture_source |
  clean age -r "$legacy_recipient" > "$parent/legacy.dump.age"
if clean "${verify[@]}" --identity-file "$parent/legacy-identity" --archive "$parent/legacy.dump.age" >/dev/null 2>&1; then
  echo "Classical archive accepted by default" >&2; exit 1
fi
clean "${verify[@]}" --identity-file "$parent/legacy-identity" --archive "$parent/legacy.dump.age" --allow-legacy-recovery
original=$(clean python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$archive")
if clean "${backup[@]}" >/dev/null 2>&1; then echo "Unexpected overwrite" >&2; exit 1; fi
unchanged=$(clean python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$archive")
[[ "$original" == "$unchanged" ]]
clean "${verify[@]}" --archive "$archive"
# Last-block corruption tests that verify checks the whole ciphertext.
clean python3 - "$archive" "$parent/tampered.dump.age" <<'PY'
from pathlib import Path
import sys
data = bytearray(Path(sys.argv[1]).read_bytes())
assert b'Synthetic published article' not in data
data[-1] ^= 1
Path(sys.argv[2]).write_bytes(data)
PY
if clean "${verify[@]}" --archive "$parent/tampered.dump.age" >/dev/null 2>&1; then
  echo "Corrupt archive accepted" >&2
  exit 1
fi
# "Wrong key" must not open the valid ciphertext.
clean age-keygen -pq -o "$parent/other-identity" 2>/dev/null
if clean python3 "$script_dir/arnite-backup.py" verify --identity-file "$parent/other-identity" \
    --scratch "$parent" --encrypted-scratch --archive "$archive" >/dev/null 2>&1; then
  echo "Wrong key accepted" >&2
  exit 1
fi
# Only synthetic fixtures use this shell path. The utility has no write-to-DB mode.
clean age -d -i "$parent/identity" "$archive" |
  clean pg_restore --exit-on-error --single-transaction --no-owner "${sock[@]}" -d arnite_fixture_restore
state=$(clean psql -XAt -v ON_ERROR_STOP=1 "${sock[@]}" arnite_fixture_restore <<'SQL'
select title from public.articles where id=1;
select label from arnite_newsletter.status where id=1;
select to_regclass('auth.only_in_source') is null;
set role arnite_fixture_reader;
select count(*) from arnite_private.controls;
SQL
)
expected=$'Synthetic published article\nSynthetic campaign\nt\nSET\n0'
if [[ "$state" != "$expected" ]]; then
  echo "Restored data, exclusion, or RLS assertion failed." >&2
  exit 1
fi
echo "Synthetic drill passed: hybrid post-quantum write, classical export refusal, explicit legacy verification, wrong key, tamper, no clobber, clean restore and RLS."

#!/usr/bin/env bash
set -eu
# Fresh local cluster on a private socket. pg_net, Vault and pg_cron are stubs.
dir=$(mktemp -d /tmp/jacoby-project-mail.XXXXXX)
cleanup() {
  pg_ctl -D "$dir/data" -m fast stop >/dev/null 2>&1 || true
  rm -rf -- "$dir"
}
trap cleanup EXIT
initdb -D "$dir/data" -A trust --no-locale -E UTF8 > "$dir/init.log" 2>&1
pg_ctl -D "$dir/data" -l "$dir/server.log" -o "-k '$dir' -h '' -p 55438" start >/dev/null
sed '/^create extension/d' supabase/ops/enable-project-emails.sql > "$dir/activate.sql"
psql -X -q -h "$dir" -p 55438 -U "$(id -un)" -d postgres -v ON_ERROR_STOP=1 \
  -f tests/sql/project-email-fixture.sql \
  -f supabase/migrations/20261218180000_project_email_notifications.sql \
  -f "$dir/activate.sql" \
  -f tests/sql/project-emails.sql

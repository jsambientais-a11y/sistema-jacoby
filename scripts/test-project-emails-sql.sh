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
  -f tests/sql/process-email-fixture.sql \
  -f supabase/migrations/20261218180000_project_email_notifications.sql \
  -f supabase/migrations/20261218203000_process_email_recipients.sql \
  -f supabase/migrations/20261218220000_subtask_emails.sql \
  -c "update public.user_permissions set task_client_ids=array[pg_temp.uid(20)] where user_id=pg_temp.uid(1)" \
  -c "insert into project_mail.subscriptions select id,pg_temp.uid(20),email from auth.users where id=pg_temp.uid(1)" \
  -f "$dir/activate.sql" \
  -c "delete from project_mail.subscriptions; update public.user_permissions set task_client_ids=null" \
  -f tests/sql/project-emails.sql \
  -f tests/sql/process-email-recipients.sql

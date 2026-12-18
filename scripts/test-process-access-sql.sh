#!/usr/bin/env bash
set -eu
# Only a temporary PostgreSQL cluster on a private Unix socket. No remote URLs.
dir=$(mktemp -d /tmp/jacoby-process-access.XXXXXX)
cleanup() {
  pg_ctl -D "$dir/data" -m fast stop >/dev/null 2>&1 || true
  rm -rf -- "$dir"
}
trap cleanup EXIT
initdb -D "$dir/data" -A trust --no-locale -E UTF8 > "$dir/init.log" 2>&1
pg_ctl -D "$dir/data" -l "$dir/server.log" -o "-k '$dir' -h '' -p 55439" start >/dev/null
psql -X -q -h "$dir" -p 55439 -U "$(id -un)" -d postgres -v ON_ERROR_STOP=1 \
  -f tests/sql/project-email-fixture.sql \
  -f tests/sql/process-access-fixture.sql \
  -f supabase/migrations/20260926174500_hide_demo_tasks_from_internal_kanban.sql \
  -f supabase/migrations/20260926180000_isolate_rag_demo_client_from_internal_lists.sql \
  -f supabase/migrations/20260926181500_restore_client_portal_links_after_demo_isolation.sql \
  -f supabase/migrations/20261218180000_project_email_notifications.sql \
  -f supabase/migrations/20261218193000_process_client_access.sql \
  -f tests/sql/process-access.sql \
  -f tests/sql/subtask-assignees.sql \
  -f tests/sql/subtask-emails.sql \
  -f tests/sql/individual-process.sql \
  -f tests/sql/step-documents.sql

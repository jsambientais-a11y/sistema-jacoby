-- Additional fields needed only by the process email suite.
alter table public.user_permissions add column task_client_ids uuid[];
alter table public.tasks add column description text, add column client_portal_visible boolean default false,
  add column client_document_request boolean default false, add column client_document_submitted_at timestamptz;
create table public.notifications(user_id uuid,task_id uuid,type text,title text,body text);
create table public.subtasks(
  id uuid primary key, task_id uuid, title text, done boolean default false,
  due_date timestamptz, completed_at timestamptz, assignee_id uuid, assignee_ids uuid[]
);

set client_min_messages=warning;
alter role service_role bypassrls;
create schema storage;
create table storage.objects(bucket_id text,name text);
create type public.app_role as enum ('admin','collaborator','client');
alter table public.user_roles alter column role type public.app_role using role::public.app_role;
alter table public.user_roles add unique(user_id,role);
alter table public.user_permissions add primary key(user_id), add column updated_by uuid;
alter table public.client_user_links add column client_id uuid;
alter table public.tasks add column created_by uuid;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('test.user',true),'')::uuid
$$;
create function public.has_role(uuid, public.app_role) returns boolean language sql stable security definer as $$
  select exists(select from public.user_roles where user_id=$1 and role=$2)
$$;
create function public.can_view_task(_task_id uuid) returns boolean language sql as $$ select false $$;
create function public.has_app_permission(text) returns boolean language sql stable security definer as $$
  select public.has_role(auth.uid(),'admin') or exists(select from public.user_permissions where user_id=auth.uid() and $1=any(permissions))
$$;
create table public.task_collaborators(task_id uuid, collaborator_id uuid);
create table public.subtasks(id uuid, task_id uuid, assignee_id uuid);
create table public.subtask_due_date_changes(subtask_id uuid);
create table public.client_files(client_id uuid);
create table public.notifications(task_id uuid, user_id uuid);
create table public.attachments(task_id uuid, storage_path text);
create table public.comments(id uuid,task_id uuid);
create table public.comment_attachments(task_id uuid,comment_id uuid);
create table public.subtask_attachments(task_id uuid,subtask_id uuid);
create table public.client_documents(client_id uuid);
alter table public.tasks enable row level security;
alter table public.clients enable row level security;
-- Simulate existing permissive legacy policies that could otherwise override a filter.
do $$ declare rel text;
begin
  foreach rel in array array['storage.objects','public.task_collaborators','public.subtasks','public.subtask_due_date_changes',
    'public.subtask_attachments','public.comment_attachments',
    'public.client_files','public.client_documents','public.notifications','public.comments','public.attachments'] loop
    execute format('alter table %s enable row level security',rel);
    execute format('create policy legacy on %s for all to authenticated using(true) with check(true)',rel);
  end loop;
end $$;
grant usage on schema public,auth,storage to authenticated,service_role;
grant select on public.client_user_links to authenticated;
grant all on public.subtask_attachments,public.comment_attachments to authenticated;
grant all on all tables in schema public to service_role;
grant all on public.tasks, public.clients, public.client_files,public.client_documents, public.task_collaborators,
  public.subtasks,public.subtask_due_date_changes,public.notifications,public.attachments,public.comments,storage.objects to authenticated;
insert into public.clients values (pg_temp.uid(21),'B',false),(pg_temp.uid(22),'C',false),(pg_temp.uid(23),'Demo',true);
update public.client_user_links set client_id=pg_temp.uid(22);
insert into public.client_user_links values(pg_temp.uid(3),pg_temp.uid(22));
insert into public.tasks(id,title,client_id,created_by,assignee_id) values
  (pg_temp.uid(40),'A',pg_temp.uid(20),pg_temp.uid(2),pg_temp.uid(2)),
  (pg_temp.uid(41),'B',pg_temp.uid(21),pg_temp.uid(2),pg_temp.uid(1)),
  (pg_temp.uid(42),'C',pg_temp.uid(22),pg_temp.uid(1),pg_temp.uid(1)),
  (pg_temp.uid(43),'Sem cliente',null,pg_temp.uid(1),pg_temp.uid(1));
insert into public.subtasks select pg_temp.uid(n+10),pg_temp.uid(n),pg_temp.uid(1) from generate_series(40,42) n;
insert into public.subtask_due_date_changes select id from public.subtasks;
insert into public.comments select id,task_id from public.subtasks;
insert into public.comment_attachments select task_id,id from public.comments;
insert into public.subtask_attachments select task_id,id from public.subtasks;
insert into public.attachments select task_id,task_id::text||'/anexo' from public.subtasks;
insert into public.notifications select task_id,assignee_id from public.subtasks;
insert into public.task_collaborators select task_id,assignee_id from public.subtasks;
insert into public.client_files select id from public.clients;
insert into public.client_documents select id from public.clients;
insert into storage.objects select 'task-attachments',storage_path from public.attachments;
insert into storage.objects select 'task-attachments','clients/'||client_id::text||'/anexo' from public.client_files;
create function public.current_client_id() returns uuid language sql as $$ select null::uuid $$;

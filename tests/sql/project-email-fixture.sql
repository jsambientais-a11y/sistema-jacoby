create role authenticated;
create role anon;
create role service_role;
create schema auth;
create schema vault;
create schema net;
create schema cron;
create view vault.decrypted_secrets as select 'project_email_cron_secret'::text as name,repeat('x',48) as decrypted_secret;
create table net.requests(url text);
create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns void
language sql as $$ insert into net.requests values($1) $$;
create table cron.jobs(name text,schedule text,statement text);
create function cron.schedule(text,text,text) returns void language sql as $$ insert into cron.jobs values ($1,$2,$3) $$;
create table auth.users(id uuid primary key, email text,email_confirmed_at timestamptz default now(),banned_until timestamptz,deleted_at timestamptz);
create table public.profiles(id uuid primary key,full_name text,is_active boolean default true);
create table public.user_roles(user_id uuid,role text);
create table public.user_permissions(user_id uuid,permissions text[]);
create table public.client_user_links(user_id uuid);
create table public.clients(id uuid primary key,name text,is_demo boolean default false);
create table public.kanban_columns(id uuid primary key,name text);
create table public.task_statuses(id uuid primary key,name text,is_completed boolean);
create table public.tasks(
  id uuid primary key default gen_random_uuid(), assignee_id uuid, client_id uuid, column_id uuid, status_id uuid,
  title text, status text default 'todo', due_date timestamptz, due_time time,
  is_demo boolean default false,deleted_at timestamptz,completed_at timestamptz
);
create function pg_temp.uid(n int) returns uuid language sql as $$ select lpad(n::text,32,'0')::uuid $$;
insert into auth.users(id,email) select pg_temp.uid(n), 'user'||n||'@example.invalid' from generate_series(1,7) n;
insert into public.profiles select id,email,true from auth.users;
insert into public.user_roles select id,case when id=pg_temp.uid(2) then 'admin' when id=pg_temp.uid(3) then 'client' else 'collaborator' end from auth.users;
insert into public.user_permissions select id, array['tasks'] from auth.users where id not in (pg_temp.uid(2),pg_temp.uid(5));
insert into public.client_user_links values(pg_temp.uid(4));
update public.profiles set is_active=false where id=pg_temp.uid(6);
update auth.users set banned_until=now()+interval '1 week' where id=pg_temp.uid(7);
insert into public.clients values(pg_temp.uid(20),'Empresa Exemplo',false);
insert into public.kanban_columns values(pg_temp.uid(30),'Abertura de serviço');
insert into public.tasks(title,assignee_id,due_date) values ('Antiga',pg_temp.uid(1),now()-interval '5 days');

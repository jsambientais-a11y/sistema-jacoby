-- No mail is sent by this migration. Activation is separate from schema installation.
create schema project_mail;
revoke all on schema project_mail from public, anon, authenticated;
create table project_mail.settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false
);
insert into project_mail.settings default values;

-- Existing tasks participate in future summaries but do not generate creation notices.
alter table public.tasks add column project_email_ready boolean not null default true;
comment on column public.tasks.project_email_ready is
  'Falso enquanto o formulário ainda prepara anexos, colaboradores ou etapas de um novo cartão.';

create table project_mail.jobs (
  id uuid primary key default gen_random_uuid(),
  task_id uuid unique references public.tasks(id) on delete cascade,
  assignee_id uuid not null references auth.users(id) on delete cascade,
  summary_on date,
  check ((task_id is null) <> (summary_on is null)),
  unique (assignee_id, summary_on),
  created_at timestamptz not null default now(),
  state text not null default 'queued' check (state in ('queued','sending','sent','skipped','failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  provider_id text,
  last_error text
);
create index project_mail_pending on project_mail.jobs (next_attempt_at) where state in ('queued','sending');

create function project_mail.on_creation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not new.project_email_ready or new.assignee_id is null or new.is_demo or new.deleted_at is not null
    or (tg_op='UPDATE' and old.project_email_ready)
    or not exists (select from project_mail.settings where enabled)
  then return new; end if;

  insert into project_mail.jobs(task_id,assignee_id) values (new.id,new.assignee_id)
    on conflict (task_id) do nothing;
  return new;
end $$;
create trigger queue_project_creation after insert or update of project_email_ready on public.tasks
  for each row execute function project_mail.on_creation();

-- Recheck the actual assignee and permissions on every attempt. Do not use
-- client contact data or the editable profile email as a delivery address.
create view project_mail.open_tasks as
select t.id, t.assignee_id, lower(trim(u.email)) as email,
  coalesce(nullif(trim(p.full_name),''),'Responsável') as person,
  t.title, c.name as client,
  coalesce(nullif(trim(k.name),''), nullif(trim(s.name),''),
    case t.status::text when 'review' then 'Em revisão' when 'in_progress' then 'Em andamento' else 'A fazer' end) as stage,
  d.due_day, to_char(t.due_time,'HH24:MI') as due_time,
  case
    when d.due_day is null then 'no_date'
    when d.due_day < d.today or (d.due_day = d.today and t.due_time < d.clock_time) then 'late'
    when d.due_day = d.today then 'today'
    else 'on_time'
  end as urgency,
  greatest(0,d.today-d.due_day) as days_late
from public.tasks t
join public.profiles p on p.id=t.assignee_id and p.is_active
join auth.users u on u.id=t.assignee_id and u.deleted_at is null
  and (u.banned_until is null or u.banned_until <= now()) and u.email_confirmed_at is not null
left join public.clients c on c.id=t.client_id
left join public.kanban_columns k on k.id=t.column_id
left join public.task_statuses s on s.id=t.status_id
cross join lateral (
  select (t.due_date at time zone 'America/Sao_Paulo')::date as due_day,
         (now() at time zone 'America/Sao_Paulo')::date as today,
         (now() at time zone 'America/Sao_Paulo')::time as clock_time
) d
where t.project_email_ready and t.deleted_at is null and not t.is_demo
  and not coalesce(c.is_demo,false) and t.status::text is distinct from 'done'
  and t.completed_at is null and not coalesce(s.is_completed,false)
  and nullif(trim(u.email),'') is not null
  and not exists(select from public.client_user_links l where l.user_id=p.id)
  and not exists(select from public.user_roles r where r.user_id=p.id and r.role::text='client')
  and (
    exists(select from public.user_roles r where r.user_id=p.id and r.role::text='admin')
    or (exists(select from public.user_roles r where r.user_id=p.id and r.role::text='collaborator')
      and exists(select from public.user_permissions a where a.user_id=p.id and 'tasks'=any(a.permissions)
        -- A instalação do escopo por cliente pode acontecer antes ou depois da fila.
        and (to_jsonb(a)->>'task_client_ids' is null or (to_jsonb(a)->'task_client_ids') ? t.client_id::text)))
  );

-- Called once each morning by the scheduler. Re-running for the same day is safe.
create function project_mail.enqueue_summaries() returns void
language sql set search_path = '' as $$
  insert into project_mail.jobs(assignee_id,summary_on)
    select distinct assignee_id, (now() at time zone 'America/Sao_Paulo')::date
    from project_mail.open_tasks
    where urgency='late' and exists(select from project_mail.settings where enabled)
    on conflict (assignee_id,summary_on) do nothing;
$$;

-- Short lease, no locks held during network I/O. Only the trusted worker can
-- request jobs. A later retry recomputes visibility, status and deadlines.
create function public.claim_project_emails() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  job project_mail.jobs%rowtype;
  items jsonb;
  messages jsonb := '[]';
  today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if not exists(select from project_mail.settings where enabled) then return messages; end if;
  for job in select * from project_mail.jobs where state in ('queued','sending')
    and next_attempt_at <= now() order by next_attempt_at, id limit 5 for update skip locked
  loop
    if job.attempts >= 5 or job.created_at < now() - interval '20 hours' or job.summary_on < today then
      update project_mail.jobs set state='failed',last_error='expired' where id=job.id;
      continue;
    end if;
    select jsonb_agg(to_jsonb(t) order by t.due_day,t.due_time,t.id) into items
      from project_mail.open_tasks t
      where t.assignee_id=job.assignee_id and
        (t.id=job.task_id or (job.summary_on=today and t.urgency='late'));
    if items is null then
      update project_mail.jobs set state='skipped' where id=job.id;
      continue;
    end if;
    update project_mail.jobs set state='sending', attempts=attempts+1,
      next_attempt_at=now()+interval '5 minutes' where id=job.id;
    messages := messages || jsonb_build_object(
      'id',job.id,'attempt',job.attempts+1,'summaryOn',job.summary_on,'items',items);
  end loop;
  return messages;
end $$;

create function public.finish_project_email(
  job_id uuid, attempt integer, delivery_id text, failure text
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update project_mail.jobs set
    state=case when nullif(delivery_id,'') is not null then 'sent'
               when attempts>=5 or failure='invalid_recipient' then 'failed' else 'queued' end,
    sent_at=case when nullif(delivery_id,'') is not null then now() end,
    provider_id=delivery_id,
    last_error=left(failure,60),
    next_attempt_at=now()+make_interval(mins=>attempts*attempts)
  where id=job_id and attempts=attempt and state='sending';
  return found;
end $$;

revoke all on all tables in schema project_mail from public, anon, authenticated;
revoke all on all functions in schema project_mail from public, anon, authenticated;
revoke all on function public.claim_project_emails(), public.finish_project_email(uuid,integer,text,text)
  from public, anon, authenticated;
grant execute on function public.claim_project_emails(), public.finish_project_email(uuid,integer,text,text) to service_role;
notify pgrst, 'reload schema';

-- One delivery per login, with different message bodies for internal and company notices.
-- Delivery modes are mutually exclusive. This migration never starts the scheduler.
alter table project_mail.settings add column delivery_mode text not null default 'process'
  check (delivery_mode in ('process','assignee'));
alter table project_mail.jobs rename column assignee_id to recipient_id;
alter table project_mail.jobs
  drop constraint jobs_task_id_key,
  drop constraint jobs_assignee_id_summary_on_key,
  add column audience text not null default 'assignee' check (audience in ('assignee','process')),
  add column company_id uuid references public.clients(id) on delete cascade,
  add constraint job_audience_company check ((audience='assignee') = (company_id is null));

-- A saved edit, repeated publication or replay of the scheduler cannot repeat an event.
create unique index internal_creation_once on project_mail.jobs(task_id) where audience='assignee';
create unique index internal_summary_once on project_mail.jobs(recipient_id,summary_on) where audience='assignee';
create unique index company_creation_once on project_mail.jobs(task_id,company_id,recipient_id)
  where audience<>'assignee';
create unique index company_summary_once on project_mail.jobs(company_id,recipient_id,summary_on)
  where audience<>'assignee';

-- Use only confirmed login addresses. Do not take an address from the task, a
-- client record or an editable profile. Each claim repeats the access checks.
create table project_mail.subscriptions (
  user_id uuid not null references auth.users(id) on delete cascade,
  company_id uuid not null references public.clients(id) on delete cascade,
  login_email text not null check (login_email=lower(trim(login_email)) and login_email<>''),
  primary key(user_id,company_id)
);
revoke all on project_mail.subscriptions from public,anon,authenticated;

create view project_mail.company_logins as
select s.user_id as recipient_id, s.company_id, 'process'::text as audience,
       lower(trim(u.email)) as email
from project_mail.subscriptions s
join public.user_permissions a on a.user_id=s.user_id and 'tasks'=any(a.permissions)
  and s.company_id=any(a.task_client_ids)
join public.profiles p on p.id=s.user_id and p.is_active
join auth.users u on u.id=s.user_id and u.email_confirmed_at is not null
  and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())
  and lower(trim(u.email))=s.login_email
where exists(select from project_mail.settings where enabled and delivery_mode='process')
  and exists(select from public.user_roles r where r.user_id=s.user_id and r.role::text='collaborator')
  and not exists(select from public.user_roles r where r.user_id=s.user_id and r.role::text in ('admin','client'))
  and not exists(select from public.client_user_links l where l.user_id=s.user_id)
  and s.login_email not like '%@master.com';

-- External messages contain only fields needed for the notice. An explicit
-- publication is required even if the board allows broader on-screen reading.
create view project_mail.company_tasks as
select t.id, a.recipient_id, a.company_id, a.audience, a.email, c.name as client,
       t.title, left(coalesce(t.description,''),6000) as description,
       d.due_day, to_char(t.due_time,'HH24:MI') as due_time,
       case when d.due_day is null then 'no_date'
         when d.due_day < d.today or (d.due_day=d.today and t.due_time<d.clock_time) then 'late'
         when d.due_day=d.today then 'today' else 'on_time' end as urgency,
       greatest(0,d.today-d.due_day) as days_late
from project_mail.company_logins a
join public.clients c on c.id=a.company_id and not c.is_demo
join public.tasks t on t.client_id=c.id
left join public.task_statuses s on s.id=t.status_id
cross join lateral (
  select (t.due_date at time zone 'America/Sao_Paulo')::date as due_day,
         (now() at time zone 'America/Sao_Paulo')::date as today,
         (now() at time zone 'America/Sao_Paulo')::time as clock_time
) d
where t.project_email_ready and t.deleted_at is null and not t.is_demo
  and t.completed_at is null and t.status::text is distinct from 'done' and not coalesce(s.is_completed,false)
  and t.client_document_request and t.client_portal_visible and t.client_document_submitted_at is null;

revoke all on project_mail.company_logins,project_mail.company_tasks from public,anon,authenticated;

create or replace function project_mail.on_creation() returns trigger
language plpgsql security definer set search_path = '' as $$
declare newly_ready boolean := tg_op='INSERT' or not old.project_email_ready;
begin
  if not new.project_email_ready or new.is_demo or new.deleted_at is not null
    or not exists (select from project_mail.settings where enabled)
  then return new; end if;

  if newly_ready and new.assignee_id is not null
     and exists (select from project_mail.settings where delivery_mode='assignee') then
    insert into project_mail.jobs(task_id,recipient_id) values (new.id,new.assignee_id)
      on conflict do nothing;
  end if;
  if new.client_id is not null and (newly_ready or old.client_id is distinct from new.client_id
      or (new.client_portal_visible and new.client_document_request
          and (old.client_portal_visible and old.client_document_request) is not true)) then
    with added as (
      insert into project_mail.jobs(task_id,recipient_id,company_id,audience)
        select id,recipient_id,company_id,audience from project_mail.company_tasks where id=new.id
        on conflict do nothing returning recipient_id,task_id
    )
    insert into public.notifications(user_id,task_id,type,title,body)
      select recipient_id,task_id,'process_publication','Nova solicitação',new.title from added;
  end if;
  return new;
end $$;

drop trigger queue_project_creation on public.tasks;
create trigger queue_project_creation after insert or update of project_email_ready,client_id,client_portal_visible,client_document_request on public.tasks
  for each row execute function project_mail.on_creation();

create or replace function project_mail.enqueue_summaries() returns void
language plpgsql set search_path = '' as $$
declare today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if not exists(select from project_mail.settings where enabled) then return; end if;
  if exists (select from project_mail.settings where delivery_mode='assignee') then
    insert into project_mail.jobs(recipient_id,summary_on)
      select distinct assignee_id,today from project_mail.open_tasks where urgency='late' on conflict do nothing;
    return;
  end if;
  insert into project_mail.jobs(recipient_id,company_id,audience,summary_on)
    select distinct recipient_id,company_id,audience,today from project_mail.company_tasks where urgency='late'
    on conflict do nothing;
end $$;

create or replace function public.claim_project_emails() returns jsonb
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
    if job.audience='assignee' then
      select jsonb_agg(to_jsonb(t) order by t.due_day,t.due_time,t.id) into items
        from project_mail.open_tasks t
        where exists (select from project_mail.settings where delivery_mode='assignee')
          and t.assignee_id=job.recipient_id and
          (t.id=job.task_id or (job.summary_on=today and t.urgency='late'));
    else
      select jsonb_agg(to_jsonb(t) order by t.due_day,t.due_time,t.id) into items
        from project_mail.company_tasks t
        where t.recipient_id=job.recipient_id and t.company_id=job.company_id
          and t.audience=job.audience and
          (t.id=job.task_id or (job.summary_on=today and t.urgency='late'));
    end if;
    if items is null then
      update project_mail.jobs set state='skipped' where id=job.id;
      continue;
    end if;
    update project_mail.jobs set state='sending', attempts=attempts+1,
      next_attempt_at=now()+interval '5 minutes' where id=job.id;
    messages := messages || jsonb_build_object(
      'id',job.id,'audience',job.audience,'recipientId',job.recipient_id,'companyId',job.company_id,
      'attempt',job.attempts+1,'summaryOn',job.summary_on,'items',items);
  end loop;
  return messages;
end $$;

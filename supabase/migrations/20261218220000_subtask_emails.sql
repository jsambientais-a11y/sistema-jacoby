-- Individual step mail uses the existing private queue and dispatcher.
-- Enable separately after deploying the compatible worker. No historical enqueue.
begin;
alter table project_mail.settings add column subtask_emails_enabled boolean not null default false;
alter table project_mail.jobs
  add column subtask_id uuid references public.subtasks(id) on delete cascade,
  add column unassigned_at timestamptz,
  drop constraint jobs_audience_check,
  drop constraint job_audience_company,
  add constraint jobs_audience_check check (audience in ('assignee','process','subtask')),
  add constraint job_audience_company check ((audience='process')=(company_id is not null)),
  add constraint job_audience_subtask check ((audience='subtask' and task_id is not null)=(subtask_id is not null));

-- Preserve sent history on reassignment, with one job per active assignment.
create unique index subtask_assignment_once on project_mail.jobs(subtask_id,recipient_id)
  where subtask_id is not null and unassigned_at is null;
create unique index subtask_digest_once on project_mail.jobs(recipient_id,summary_on)
  where audience='subtask' and summary_on is not null;

-- Only explicit selections in the multi-person picker, never the parent
-- assignee, collaborators, portal contacts or the whole company subscription.
create view project_mail.subtask_items as
select t.id, s.id as subtask_id, r.recipient_id, 'subtask'::text as audience,
  lower(trim(u.email)) as email, t.title as process_title, s.title, c.name as client,
  d.due_day, null::text as due_time,
  case when d.due_day is null then 'no_date'
       when d.due_day<d.today then 'late'
       when d.due_day=d.today then 'today' else 'on_time' end as urgency,
  greatest(0,d.today-d.due_day) as days_late
from public.subtasks s
join public.tasks t on t.id=s.task_id
cross join lateral unnest(s.assignee_ids) r(recipient_id)
join public.profiles p on p.id=r.recipient_id and p.is_active
join auth.users u on u.id=p.id and u.email_confirmed_at is not null and u.deleted_at is null
  and (u.banned_until is null or u.banned_until<=now())
left join public.clients c on c.id=t.client_id
left join public.task_statuses st on st.id=t.status_id
cross join lateral (
  select (s.due_date at time zone 'America/Sao_Paulo')::date as due_day,
    (now() at time zone 'America/Sao_Paulo')::date as today
) d
where exists (select from project_mail.settings where enabled and subtask_emails_enabled and delivery_mode='process')
  and not s.done and s.completed_at is null and t.project_email_ready
  and not t.is_demo and not coalesce(c.is_demo,false) and t.deleted_at is null
  and t.completed_at is null and t.status::text is distinct from 'done' and not coalesce(st.is_completed,false)
  and t.client_document_submitted_at is null
  and nullif(trim(u.email),'') is not null
  and (lower(trim(u.email)) not like '%@master.com' or lower(trim(u.email))='jacoby@master.com')
  and not exists(select from public.client_user_links l where l.user_id=p.id)
  and not exists(select from public.user_roles ur where ur.user_id=p.id and ur.role::text='client')
  and (exists(select from public.user_roles ur where ur.user_id=p.id and ur.role::text='admin')
    or (exists(select from public.user_roles ur where ur.user_id=p.id and ur.role::text='collaborator')
      and exists(select from public.user_permissions a where a.user_id=p.id and 'tasks'=any(a.permissions)
        and (a.task_client_ids is null or t.client_id=any(a.task_client_ids)))));
revoke all on project_mail.subtask_items from public,anon,authenticated;

create function project_mail.on_subtask_assignment() returns trigger
language plpgsql security definer set search_path='' as $$
declare previous uuid[] := '{}';
begin
  if tg_op='UPDATE' then
    previous := coalesce(old.assignee_ids,array_remove(array[old.assignee_id],null));
    update project_mail.jobs set unassigned_at=now(),
      state=case when state in ('queued','sending') then 'skipped' else state end
      where subtask_id=new.id and unassigned_at is null
        and not (recipient_id=any(coalesce(new.assignee_ids,'{}')));
  end if;
  insert into project_mail.jobs(task_id,subtask_id,recipient_id,audience)
    select id,subtask_id,recipient_id,audience from project_mail.subtask_items
    where subtask_id=new.id and not (recipient_id=any(previous))
    on conflict do nothing;
  return new;
end $$;
revoke all on function project_mail.on_subtask_assignment() from public,anon,authenticated;
create trigger queue_subtask_assignment after insert or update of assignee_ids,assignee_id on public.subtasks
  for each row execute function project_mail.on_subtask_assignment();

-- The task editor saves the steps before marking a new card ready.
create function project_mail.on_subtasks_ready() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into project_mail.jobs(task_id,subtask_id,recipient_id,audience)
    select id,subtask_id,recipient_id,audience from project_mail.subtask_items
    where id=new.id on conflict do nothing;
  return new;
end $$;
revoke all on function project_mail.on_subtasks_ready() from public,anon,authenticated;
create trigger queue_subtasks_ready after update of project_email_ready on public.tasks
  for each row when (new.project_email_ready and not old.project_email_ready)
  execute function project_mail.on_subtasks_ready();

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
  insert into project_mail.jobs(recipient_id,audience,summary_on)
    select distinct recipient_id,audience,today from project_mail.subtask_items where urgency='late'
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
    elsif job.audience='subtask' then
      select jsonb_agg(to_jsonb(t) order by t.due_day,t.id,t.subtask_id) into items
        from project_mail.subtask_items t
        where t.recipient_id=job.recipient_id and job.unassigned_at is null and
          ((t.subtask_id=job.subtask_id and t.id=job.task_id)
            or (job.summary_on=today and t.urgency='late'));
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
commit;

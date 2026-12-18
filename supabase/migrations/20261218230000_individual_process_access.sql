-- Individual access is a subset of the single-client processes-only role.
-- No user, company, existing assignment, or pending delivery is rewritten.
begin;
create function public.individual_process_access() returns boolean
language sql stable security definer set search_path='' as $$
  select public.process_only_user() and exists(
    select from public.user_permissions a where a.user_id=auth.uid() and cardinality(a.task_client_ids)=1
  ) and not public.has_role(auth.uid(),'admin') and not public.has_role(auth.uid(),'client')
$$;
revoke all on function public.individual_process_access() from public,anon;
grant execute on function public.individual_process_access() to authenticated,service_role;

-- Check membership as the caller without recursive task / subtask RLS.
create or replace function public.can_view_task(_task_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select from public.tasks t cross join (select public.process_client_scope() ids) scope
    where t.id=_task_id and case when scope.ids is not null then
      not t.is_demo and t.client_id=any(scope.ids) and (
        not public.individual_process_access() or (
          t.deleted_at is null and (
            (not t.project_email_ready and t.created_by=auth.uid()) or
            (t.project_email_ready and (
              t.assignee_id=auth.uid() or exists(
                select from public.task_collaborators tc where tc.task_id=t.id and tc.collaborator_id=auth.uid()
              ) or exists(
                select from public.subtasks s where s.task_id=t.id
                  and auth.uid()=any(coalesce(s.assignee_ids,array[s.assignee_id]))
              )
            ))
          )
        )
      )
    else public.has_role(auth.uid(),'admin') or t.assignee_id=auth.uid() or t.created_by=auth.uid()
      or exists(select from public.task_collaborators tc where tc.task_id=t.id and tc.collaborator_id=auth.uid())
      or exists(select from public.subtasks s where s.task_id=t.id and (
        s.assignee_id=auth.uid() or (auth.uid()=any(s.assignee_ids)
          and public.has_app_permission('tasks') and not public.has_role(auth.uid(),'client'))))
    end
  )
$$;

-- Additional restrictions also apply when an older permissive policy exists.
create policy individual_cards on public.tasks as restrictive for all to authenticated
  using (not (select public.individual_process_access()) or public.can_view_task(id))
  with check (true);
create policy individual_new_card on public.tasks as restrictive for insert to authenticated
  with check (not (select public.individual_process_access())
    or (created_by=auth.uid() and assignee_id=auth.uid()
      and client_portal_visible is not true and client_document_request is not true));
create policy individual_steps on public.subtasks as restrictive for all to authenticated
  using (not (select public.individual_process_access()) or
    (select auth.uid())=any(coalesce(assignee_ids,array[assignee_id])))
  with check (not (select public.individual_process_access()) or
    (select auth.uid())=any(coalesce(assignee_ids,array[assignee_id])));

-- Members cannot change the recipients of a card or of their own step.
create function public.guard_individual_recipients() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not public.individual_process_access() then return new; end if;
  if tg_table_name='tasks' then
    if new.assignee_id is not distinct from old.assignee_id and new.client_id is not distinct from old.client_id
       and new.created_by is not distinct from old.created_by and new.id=old.id
       and new.client_portal_visible is not distinct from old.client_portal_visible
       and new.client_document_request is not distinct from old.client_document_request
       and (new.project_email_ready=old.project_email_ready or (new.project_email_ready and old.created_by=auth.uid()))
    then return new; end if;
  elsif tg_op='INSERT' then
    if new.assignee_ids=array[auth.uid()] then return new; end if;
  elsif new.id=old.id and new.assignee_id is not distinct from old.assignee_id
    and new.assignee_ids is not distinct from old.assignee_ids and new.task_id=old.task_id
    and new.comment_id is not distinct from old.comment_id then return new;
  end if;
  raise exception 'A equipe Jacoby gerencia os responsáveis do processo.' using errcode='42501';
end $$;
revoke all on function public.guard_individual_recipients() from public,anon,authenticated;
create trigger protect_process_members before update on public.tasks
  for each row execute function public.guard_individual_recipients();
-- Runs after prepare_subtask_assignees has normalized the array.
create trigger protect_step_members before insert or update on public.subtasks
  for each row execute function public.guard_individual_recipients();
create policy personal_members_insert on public.task_collaborators as restrictive for insert to authenticated
  with check (not (select public.individual_process_access()));
create policy personal_members_update on public.task_collaborators as restrictive for update to authenticated
  using (not (select public.individual_process_access()));
create policy personal_members_delete on public.task_collaborators as restrictive for delete to authenticated
  using (not (select public.individual_process_access()));

-- Stage associations must still be current even in an old notification.
create policy individual_notices on public.notifications as restrictive for select to authenticated
  using (not (select public.individual_process_access()) or (
    user_id=(select auth.uid()) and (
      (subtask_id is null and type<>'subtask_assignment') or exists (
        select from public.subtasks s where s.id=notifications.subtask_id and s.task_id=notifications.task_id
      )
    )
  ));
create policy individual_comments on public.comments as restrictive for all to authenticated
  using (not (select public.individual_process_access()) or author_id=(select auth.uid()));
create policy individual_history on public.task_history as restrictive for select to authenticated
  using (not (select public.individual_process_access()) or user_id=(select auth.uid()));
create policy individual_interruptions on public.task_interruptions as restrictive for select to authenticated
  using (not (select public.individual_process_access()) or user_id=(select auth.uid()));

-- Keep general attachments on an accessible card. A subfolder is private to
-- its own step/comment. Reject forged associations and unrelated task paths.
create or replace function public.process_file_allowed(path text) returns boolean
language sql stable security definer set search_path='' as $$
  select case
    when split_part(path,'/',1)='notes' then not public.process_only_user()
    when scope.ids is null then true
    when split_part(path,'/',1)='clients' then public.has_app_permission('clients') or exists(
      select from unnest(scope.ids) c where c::text=split_part(path,'/',2))
    else exists(select from public.tasks t where t.id::text=split_part(path,'/',1)
      and not t.is_demo and t.client_id=any(scope.ids) and (
        not public.individual_process_access() or (public.can_view_task(t.id) and case
          when split_part(path,'/',2)='subtasks' then exists(
            select from public.subtasks s where s.task_id=t.id and s.id::text=split_part(path,'/',3)
              and auth.uid()=any(coalesce(s.assignee_ids,array[s.assignee_id])))
          when split_part(path,'/',2)='comments' then exists(
            select from public.comments c where c.task_id=t.id and c.id::text=split_part(path,'/',3)
              and c.author_id=auth.uid())
          else true end)))
  end from (select public.process_client_scope() ids) scope
$$;
create policy individual_attachments on public.attachments as restrictive for all to authenticated
  using (not (select public.individual_process_access()) or
    (split_part(storage_path,'/',1)=task_id::text and public.process_file_allowed(storage_path)));

-- The optional attachment and date tables use process_subtask_parent,
-- process_comment_parent and process_subtask_dates, which query rows under RLS.

-- A personal login cannot receive every publication of its company through
-- an older subscription. Keep the old path intact for other configurations.
create view project_mail.subscription_tasks as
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
create view project_mail.personal_logins as
select p.id as recipient_id,a.task_client_ids[1] as company_id,lower(trim(u.email)) as email
from public.user_permissions a
join public.profiles p on p.id=a.user_id and p.is_active
join auth.users u on u.id=p.id and u.deleted_at is null and u.email_confirmed_at is not null
  and (u.banned_until is null or u.banned_until<=now())
where cardinality(a.task_client_ids)=1 and 'tasks'=any(a.permissions)
  and a.permissions <@ array['tasks','billing_lock_finalized','billing_append_finalized_invoice']::text[]
  and nullif(trim(u.email),'') is not null and lower(trim(u.email)) not like '%@master.com'
  and public.has_role(p.id,'collaborator') and not public.has_role(p.id,'client')
  and not public.has_role(p.id,'admin')
  and not exists(select from public.client_user_links l where l.user_id=p.id)
  and exists(select from project_mail.settings where enabled and delivery_mode='process');

-- A card with steps is handled exclusively by the step queue. No general
-- message or digest containing the parent description goes to a step recipient.
create or replace view project_mail.company_tasks as
select st.*, false as individual, null::text as task_stage
from project_mail.subscription_tasks st
where not exists(select from public.user_permissions a where a.user_id=st.recipient_id
  and cardinality(a.task_client_ids)=1 and 'tasks'=any(a.permissions)
  and a.permissions <@ array['tasks','billing_lock_finalized','billing_append_finalized_invoice']::text[])
union all
select t.id, l.recipient_id, l.company_id, 'process'::text, l.email, c.name,
  t.title, left(coalesce(t.description,''),6000), d.due_day, to_char(t.due_time,'HH24:MI'),
  case when d.due_day is null then 'no_date'
       when d.due_day<d.today or (d.due_day=d.today and t.due_time<d.clock_time) then 'late'
       when d.due_day=d.today then 'today' else 'on_time' end,
  greatest(0,d.today-d.due_day), true,
  coalesce(nullif(trim(k.name),''),nullif(trim(s.name),''),'Pendente')
from project_mail.personal_logins l
join public.clients c on c.id=l.company_id and not c.is_demo
join public.tasks t on t.client_id=c.id
left join public.task_statuses s on s.id=t.status_id
left join public.kanban_columns k on k.id=t.column_id
cross join lateral (
  select (t.due_date at time zone 'America/Sao_Paulo')::date as due_day,
    (now() at time zone 'America/Sao_Paulo')::date as today,
    (now() at time zone 'America/Sao_Paulo')::time as clock_time
) d
where t.project_email_ready and t.deleted_at is null and not t.is_demo and t.completed_at is null
  and t.status::text is distinct from 'done' and not coalesce(s.is_completed,false)
  and t.client_document_submitted_at is null
  and (t.assignee_id=l.recipient_id or exists(select from public.task_collaborators tc
       where tc.task_id=t.id and tc.collaborator_id=l.recipient_id))
  and not exists(select from public.subtasks s where s.task_id=t.id);

-- Use the step's plain-text notes only. Never substitute the parent description.
create or replace view project_mail.subtask_items as
select t.id, s.id as subtask_id, r.recipient_id, 'subtask'::text as audience,
  lower(trim(u.email)) as email, t.title as process_title, s.title, c.name as client,
  d.due_day, null::text as due_time,
  case when d.due_day is null then 'no_date'
       when d.due_day<d.today then 'late'
       when d.due_day=d.today then 'today' else 'on_time' end as urgency,
  greatest(0,d.today-d.due_day) as days_late,
  left(coalesce(s.notes,''),6000) as step_notes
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
revoke all on project_mail.subscription_tasks,project_mail.company_tasks,project_mail.subtask_items,project_mail.personal_logins
  from public,anon,authenticated;

-- Normal assignment triggers already notify direct participants in the bell.
create or replace function project_mail.on_creation() returns trigger
language plpgsql security definer set search_path='' as $$
declare newly_ready boolean := tg_op='INSERT' or not old.project_email_ready;
begin
  if not new.project_email_ready or new.is_demo or new.deleted_at is not null
    or not exists(select from project_mail.settings where enabled) then return new; end if;
  if newly_ready and new.assignee_id is not null
    and exists(select from project_mail.settings where delivery_mode='assignee') then
    insert into project_mail.jobs(task_id,recipient_id) values(new.id,new.assignee_id)
      on conflict do nothing;
  end if;
  if new.client_id is not null and (newly_ready or old.client_id is distinct from new.client_id
      or old.assignee_id is distinct from new.assignee_id
      or (new.client_portal_visible and new.client_document_request
        and (old.client_portal_visible and old.client_document_request) is not true)) then
    with targets as materialized (
      select * from project_mail.company_tasks where id=new.id and (
        newly_ready or old.client_id is distinct from new.client_id
        or (individual and recipient_id=new.assignee_id and old.assignee_id is distinct from new.assignee_id)
        or (not individual and new.client_portal_visible and new.client_document_request
          and (old.client_portal_visible and old.client_document_request) is not true))
    ), added as (
      insert into project_mail.jobs(task_id,recipient_id,company_id,audience)
        select id,recipient_id,company_id,audience from targets
        on conflict do nothing returning recipient_id,task_id
    )
    insert into public.notifications(user_id,task_id,type,title,body)
      select a.recipient_id,a.task_id,'process_publication','Nova solicitação',new.title
      from added a join targets x using(recipient_id) where not x.individual;
  end if;
  return new;
end $$;
drop trigger queue_project_creation on public.tasks;
create trigger queue_project_creation after insert or update of project_email_ready,client_id,assignee_id,client_portal_visible,client_document_request on public.tasks
  for each row execute function project_mail.on_creation();

create function project_mail.on_personal_collaborator() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into project_mail.jobs(task_id,recipient_id,company_id,audience)
    select id,recipient_id,company_id,audience from project_mail.company_tasks
      where individual and id=new.task_id and recipient_id=new.collaborator_id on conflict do nothing;
  return new;
end $$;
revoke all on function project_mail.on_personal_collaborator() from public,anon,authenticated;
create trigger queue_personal_collaborator after insert or update of collaborator_id,task_id on public.task_collaborators
  for each row execute function project_mail.on_personal_collaborator();

notify pgrst,'reload schema';
commit;

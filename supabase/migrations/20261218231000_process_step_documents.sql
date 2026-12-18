-- Each request has its own ID. A reference file, a reply to another request,
-- or an upload on the parent cannot satisfy a new request.
begin;
-- The legacy subtasks_all_auth policy alone also accepts nonparticipants.
-- Restrict the step itself as well as its files to authorized process users.
create policy process_step_participants on public.subtasks as restrictive for all to authenticated
  using ((select public.has_app_permission('tasks')) and not (select public.has_role(auth.uid(),'client'))
    and public.can_view_task(task_id));
alter table public.subtasks
  add column document_individual boolean not null default false,
  add column document_request text check (length(document_request) between 1 and 2000),
  add column document_request_id uuid,
  add column document_requested_by uuid references auth.users(id) on delete set null;

-- Only identifiers already eligible for this company. The picker must not
-- expose login addresses, portal users or unrelated companies.
create function public.individual_document_recipients(_client_id uuid) returns setof uuid
language sql stable security definer set search_path='' as $$
  select a.user_id from public.user_permissions a
  join auth.users u on u.id=a.user_id and u.email_confirmed_at is not null
  where not public.individual_process_access() and _client_id is not null
    and a.task_client_ids=array[_client_id] and 'tasks'=any(a.permissions)
    and a.permissions <@ array['tasks','billing_lock_finalized','billing_append_finalized_invoice']::text[]
    and public.has_role(a.user_id,'collaborator') and not public.has_role(a.user_id,'admin')
    and a.user_id in (select public.eligible_subtask_assignees(_client_id))
    and nullif(trim(u.email),'') is not null and lower(trim(u.email)) not like '%@master.com'
$$;
revoke all on function public.individual_document_recipients(uuid) from public,anon;
grant execute on function public.individual_document_recipients(uuid) to authenticated;

-- A private request is a separate step, even when the parent is shared.
-- It may be unassigned, but must never be repurposed for another recipient.
create function public.guard_individual_document() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if old.document_individual=new.document_individual and (
      not old.document_individual or (new.task_id=old.task_id and
        (new.assignee_ids=old.assignee_ids or cardinality(new.assignee_ids)=0))
    ) then return new; end if;
  elsif not new.document_individual or (
    nullif(btrim(new.document_request),'') is not null and new.due_date is not null
    and cardinality(new.assignee_ids)=1 and exists (
      select from public.tasks t where t.id=new.task_id and public.can_view_task(t.id)
        and t.deleted_at is null and t.completed_at is null and t.status::text is distinct from 'done'
        and new.assignee_ids[1] in (select public.individual_document_recipients(t.client_id))
    )
  ) then return new;
  end if;
  raise exception 'Pedido individual. Crie um novo pedido para outro acesso da empresa.' using errcode='42501';
end $$;
revoke all on function public.guard_individual_document() from public,anon,authenticated;
create trigger validate_individual_document before insert or update of document_individual,assignee_id,assignee_ids,task_id
  on public.subtasks for each row execute function public.guard_individual_document();

create function public.set_step_request() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  new.document_request:=nullif(btrim(new.document_request),'');
  if tg_op='UPDATE' and new.document_request is not distinct from old.document_request then
    new.document_request_id:=old.document_request_id;
    new.document_requested_by:=old.document_requested_by;
    return new;
  end if;
  if tg_op='UPDATE' or new.document_request is not null then
    if public.individual_process_access() or public.has_role(auth.uid(),'client')
      or not public.has_app_permission('tasks') or not public.can_view_task(new.task_id)
      or auth.uid() is null then
      raise exception 'Sem permissão para definir pedidos de documentos.' using errcode='42501';
    end if;
    if new.document_request is not null and new.done then
      raise exception 'Reabra a subtarefa antes de solicitar documentos.' using errcode='23514';
    end if;
  end if;
  new.document_request_id:=case when new.document_request is not null then gen_random_uuid() end;
  new.document_requested_by:=case when new.document_request is not null then auth.uid() end;
  return new;
end $$;
revoke all on function public.set_step_request() from public,anon,authenticated;
create trigger set_step_request before insert or update of document_request,document_request_id,document_requested_by
  on public.subtasks for each row execute function public.set_step_request();

-- Some installations have only the attachment bucket and the generated TS types.
create table if not exists public.subtask_attachments (
  id uuid primary key default gen_random_uuid(),
  subtask_id uuid not null references public.subtasks(id) on delete cascade,
  task_id uuid not null references public.tasks(id) on delete cascade,
  file_name text not null, storage_path text not null, mime_type text, size_bytes bigint,
  uploaded_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now()
);
alter table public.subtask_attachments add column request_id uuid;
create unique index step_file_path on public.subtask_attachments(storage_path);
create index step_file_lookup on public.subtask_attachments(subtask_id,created_at);
alter table public.subtask_attachments enable row level security;
drop policy if exists subtask_attachments_all on public.subtask_attachments;
revoke all on public.subtask_attachments from public,anon,authenticated;
grant select,insert,delete on public.subtask_attachments to authenticated;
grant all on public.subtask_attachments to service_role;

-- Same rule for metadata and private Storage. No portal or company-wide grant.
-- On a shared step individual logins share references but replies stay personal.
create function public.step_file_access(path text) returns boolean
language sql stable security definer set search_path='' as $$
  select public.has_app_permission('tasks') and not public.has_role(auth.uid(),'client')
    and exists(select from public.profiles p where p.id=auth.uid() and p.is_active)
    and exists (
      select from public.subtasks s join public.tasks t on t.id=s.task_id
      where split_part(path,'/',1)=t.id::text and split_part(path,'/',2)='subtasks'
        and split_part(path,'/',3)=s.id::text and split_part(path,'/',4)<>''
        and t.deleted_at is null and public.can_view_task(t.id)
        and (not public.individual_process_access() or (
          auth.uid()=any(coalesce(s.assignee_ids,array[s.assignee_id]))
          and not exists(select from public.subtask_attachments a where a.storage_path=path
            and a.request_id is not null and a.uploaded_by is distinct from auth.uid())
        ))
    )
$$;
revoke all on function public.step_file_access(text) from public,anon;
grant execute on function public.step_file_access(text) to authenticated,service_role;
create policy step_file_read on public.subtask_attachments for select to authenticated
  using (public.step_file_access(storage_path) and split_part(storage_path,'/',1)=task_id::text
    and split_part(storage_path,'/',3)=subtask_id::text);
create policy step_file_add on public.subtask_attachments for insert to authenticated
  with check (uploaded_by=auth.uid() and public.step_file_access(storage_path));
create policy step_file_remove on public.subtask_attachments for delete to authenticated
  using (public.step_file_access(storage_path) and (uploaded_by=auth.uid() or public.has_role(auth.uid(),'admin')));

-- Keep permissions of all non-step paths unchanged. No overwrite or moving
-- another file into a subtask. Upload uses a new random name, never upsert.
create policy step_storage_boundary on storage.objects as restrictive for all to authenticated
  using (case when bucket_id='task-attachments' and split_part(name,'/',2)='subtasks'
    then public.step_file_access(name) else true end)
  with check (case when bucket_id='task-attachments' and split_part(name,'/',2)='subtasks'
    then public.step_file_access(name) else true end);
create policy step_storage_immutable on storage.objects as restrictive for update to authenticated
  using (bucket_id<>'task-attachments' or split_part(name,'/',2)<>'subtasks')
  with check (bucket_id<>'task-attachments' or split_part(name,'/',2)<>'subtasks');
create policy step_storage_remove on storage.objects as restrictive for delete to authenticated
  using (bucket_id<>'task-attachments' or split_part(name,'/',2)<>'subtasks'
    or owner_id=auth.uid()::text or public.has_role(auth.uid(),'admin'));
-- An unfinished upload (or a failed removal) has no metadata to identify
-- it as a private reply. Only its uploader may read it until linked.
create policy linked_step_files on storage.objects as restrictive for select to authenticated
  using (bucket_id<>'task-attachments' or split_part(name,'/',2)<>'subtasks'
    or owner_id=auth.uid()::text or exists (
      select from public.subtask_attachments a where a.storage_path=objects.name
    ));

create function public.validate_step_attachment() returns trigger
language plpgsql security definer set search_path='' as $$
declare step public.subtasks%rowtype;
begin
  select * into step from public.subtasks where id=new.subtask_id and task_id=new.task_id for share;
  if not found or auth.uid() is null or new.uploaded_by is distinct from auth.uid()
    or not public.step_file_access(new.storage_path)
    or split_part(new.storage_path,'/',1)<>new.task_id::text
    or split_part(new.storage_path,'/',3)<>new.subtask_id::text
    or not exists(select from storage.objects o where o.bucket_id='task-attachments'
      and o.name=new.storage_path and o.owner_id=auth.uid()::text) then
    raise exception 'Arquivo sem vínculo válido com esta subtarefa.' using errcode='42501';
  end if;
  -- A stale form may attempt to upload a shared reference after a request
  -- was created. Require the current request ID before accepting a reply.
  if new.request_id is null and step.document_request_id is not null
    and not step.done and public.individual_process_access() then
    raise exception 'Abra o pedido e use Enviar documentos para responder em particular.' using errcode='42501';
  end if;
  if new.request_id is not null and (
      step.document_request_id is distinct from new.request_id or step.done
      or not coalesce(auth.uid()=any(coalesce(step.assignee_ids,array[step.assignee_id])),false)
    ) then
    raise exception 'Confira a solicitação atual e os responsáveis da subtarefa.' using errcode='42501';
  end if;
  new.created_at:=now();
  return new;
end $$;
revoke all on function public.validate_step_attachment() from public,anon,authenticated;
create trigger validate_step_attachment before insert on public.subtask_attachments
  for each row execute function public.validate_step_attachment();

create policy step_notices_server_only on public.notifications as restrictive for insert to authenticated
  with check (type not in ('step_document_received','step_document_requested'));

create function public.notify_step_reply() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into public.notifications (user_id,task_id,subtask_id,type,title,body)
  select distinct u.id,t.id,s.id,'step_document_received','Documento recebido na subtarefa',
    concat_ws(' · ',left(t.title,110),left(regexp_replace(s.title,'<[^>]+>','','g'),120),left(new.file_name,140))
  from public.subtasks s join public.tasks t on t.id=s.task_id
  join auth.users u on u.id=s.document_requested_by or (
    public.individual_process_access() and lower(u.email)='jacoby@master.com'
    and public.has_role(u.id,'admin'))
  join public.profiles p on p.id=u.id and p.is_active
  where s.id=new.subtask_id and s.document_request_id=new.request_id
    and u.id<>new.uploaded_by and u.deleted_at is null and not public.has_role(u.id,'client')
    and (public.has_role(u.id,'admin') or exists (
      select from public.user_permissions a where a.user_id=u.id and 'tasks'=any(a.permissions)
        and (a.task_client_ids is null or t.client_id=any(a.task_client_ids))
        and (a.task_client_ids is not null or t.created_by=u.id or t.assignee_id=u.id or exists(
          select from public.task_collaborators tc where tc.task_id=t.id and tc.collaborator_id=u.id)
          or exists(select from public.subtasks st where st.task_id=t.id and u.id=any(coalesce(st.assignee_ids,array[st.assignee_id]))))
    ));
  return new;
end $$;
revoke all on function public.notify_step_reply() from public,anon,authenticated;
create trigger notify_step_reply after insert on public.subtask_attachments
  for each row when (new.request_id is not null) execute function public.notify_step_reply();


create or replace view project_mail.subtask_items as
select t.id, s.id as subtask_id, r.recipient_id, 'subtask'::text as audience,
  lower(trim(u.email)) as email, t.title as process_title, s.title, c.name as client,
  d.due_day, null::text as due_time,
  case when d.due_day is null then 'no_date'
       when d.due_day<d.today then 'late'
       when d.due_day=d.today then 'today' else 'on_time' end as urgency,
  greatest(0,d.today-d.due_day) as days_late,
  left(coalesce(s.notes,''),6000) as step_notes, s.document_request, s.document_request_id
from public.subtasks s
join public.tasks t on t.id=s.task_id
cross join lateral unnest(coalesce(s.assignee_ids,case when s.document_request_id is not null then array[s.assignee_id] end)) r(recipient_id)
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
-- A request made after assignment is its own event. If the assignment is
-- still waiting in the queue, its payload already contains the current request.
alter table project_mail.jobs add column step_request_id uuid;
drop index project_mail.subtask_assignment_once;
create unique index subtask_assignment_once on project_mail.jobs(subtask_id,recipient_id)
  where subtask_id is not null and unassigned_at is null and step_request_id is null;
create unique index step_request_once on project_mail.jobs(step_request_id,recipient_id)
  where step_request_id is not null and unassigned_at is null;

create function project_mail.on_step_request() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if old.document_request_id is not distinct from new.document_request_id then return new; end if;
  update project_mail.jobs set state='skipped'
    where subtask_id=new.id and step_request_id is not null and state in ('queued','sending');
  delete from public.notifications where subtask_id=new.id and type='step_document_requested';
  if new.document_request_id is null then return new; end if;
  insert into project_mail.jobs(task_id,subtask_id,recipient_id,audience,step_request_id)
    select t.id,t.subtask_id,t.recipient_id,t.audience,t.document_request_id
      from project_mail.subtask_items t
      where t.subtask_id=new.id and t.recipient_id=any(coalesce(old.assignee_ids,array[old.assignee_id]))
        and not exists(select from project_mail.jobs j where j.subtask_id=t.subtask_id
          and j.recipient_id=t.recipient_id and j.state='queued' and j.unassigned_at is null)
      on conflict do nothing;
  insert into public.notifications (user_id,task_id,subtask_id,type,title,body)
    select t.recipient_id,t.id,t.subtask_id,'step_document_requested','Documento solicitado na subtarefa',
      concat_ws(' · ',left(t.process_title,110),left(regexp_replace(t.title,'<[^>]+>','','g'),120),left(t.document_request,140))
      from project_mail.subtask_items t
      where t.subtask_id=new.id and t.recipient_id<>auth.uid()
        and t.recipient_id=any(coalesce(old.assignee_ids,array[old.assignee_id]));
  return new;
end $$;
revoke all on function project_mail.on_step_request() from public,anon,authenticated;
create trigger queue_step_request after update of document_request on public.subtasks
  for each row execute function project_mail.on_step_request();

create function project_mail.clear_removed_step_requests() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from public.notifications where subtask_id=new.id and type='step_document_requested'
    and not (user_id=any(coalesce(new.assignee_ids,'{}')));
  return new;
end $$;
revoke all on function project_mail.clear_removed_step_requests() from public,anon,authenticated;
create trigger clear_removed_step_requests after update of assignee_ids,assignee_id on public.subtasks
  for each row execute function project_mail.clear_removed_step_requests();

notify pgrst,'reload schema';
commit;

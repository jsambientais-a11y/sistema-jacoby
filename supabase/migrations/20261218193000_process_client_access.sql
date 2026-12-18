-- No backfill. NULL preserves the team's participation-based rules.
begin;
alter table public.user_permissions add column task_client_ids uuid[]
  check (task_client_ids is null or (cardinality(task_client_ids) > 0 and array_position(task_client_ids, null) is null));
comment on column public.user_permissions.task_client_ids is
  'NULL = participação original. Lista = gestão apenas dos processos dos clientes indicados.';

-- The admin-user-access function supplies the verified caller. Never expose
-- this RPC to a browser. Role, module list and scope change in one transaction.
create function public.save_process_access(
  actor uuid, target uuid, new_role text, new_permissions text[], allowed_clients uuid[]
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  if not exists (select from public.user_roles r join public.profiles p on p.id=r.user_id
      where r.user_id=actor and r.role='admin' and p.is_active)
    or target=actor or new_role not in ('collaborator','admin') or new_role is null
    or new_permissions is null or array_position(new_permissions,null) is not null then
    raise exception 'Acesso administrativo inválido.';
  end if;

  perform 1 from public.profiles where id=target for update;
  if not found or exists (select from public.client_user_links where user_id=target)
     or exists (select from public.user_roles where user_id=target and role='client') then
    raise exception 'Este cadastro não é um acesso interno.';
  end if;
  if allowed_clients is not null and (
    new_role <> 'collaborator' or not ('tasks'=any(new_permissions))
    or cardinality(allowed_clients)=0 or cardinality(allowed_clients) <>
      (select count(*) from public.clients c where c.id=any(allowed_clients) and not c.is_demo)
  ) then
    raise exception 'Escolha clientes válidos para a Gestão de Processos.';
  end if;

  delete from public.user_roles where user_id=target and role::text<>new_role;
  insert into public.user_roles(user_id,role) values(target,new_role::public.app_role) on conflict do nothing;
  -- Turning off the module must not silently release an existing restriction.
  if new_role='collaborator' and not ('tasks'=any(new_permissions)) then
    select task_client_ids into allowed_clients from public.user_permissions where user_id=target;
  end if;
  insert into public.user_permissions(user_id,permissions,task_client_ids,updated_by)
    values(target,new_permissions,allowed_clients,actor)
    on conflict(user_id) do update set permissions=excluded.permissions,
      task_client_ids=excluded.task_client_ids, updated_by=excluded.updated_by;
end $$;
revoke all on function public.save_process_access(uuid,uuid,text,text[],uuid[]) from public, anon, authenticated;
grant execute on function public.save_process_access(uuid,uuid,text,text[],uuid[]) to service_role;

-- Only the caller's effective scope is visible. A removed client, an empty
-- effective selection or a deactivated collaborator never restores wider access.
create function public.process_client_scope() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select case when a.task_client_ids is not null then array(
    select c.id from public.clients c where c.id=any(a.task_client_ids) and not c.is_demo
      and 'tasks'=any(a.permissions) and exists (
        select from public.profiles p where p.id=a.user_id and p.is_active)
  ) end
  from public.user_permissions a where a.user_id=auth.uid()
    and public.has_role(a.user_id,'collaborator') and not public.has_role(a.user_id,'admin')
    and not public.has_role(a.user_id,'client')
$$;
create function public.process_only_user() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from public.user_permissions a where a.user_id=auth.uid()
    and public.has_role(a.user_id,'collaborator') and not public.has_role(a.user_id,'admin')
    and not public.has_role(a.user_id,'client') and 'tasks'=any(a.permissions)
    and a.permissions <@ array['tasks','billing_lock_finalized','billing_append_finalized_invoice']::text[])
$$;
revoke all on function public.process_client_scope(), public.process_only_user() from public, anon;
grant execute on function public.process_client_scope(), public.process_only_user() to authenticated, service_role;

-- Preserve can_view_task's original rules for everyone without an explicit
-- selection, including administrators. The portal keeps its own linked policy.
create or replace function public.can_view_task(_task_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select from public.tasks t cross join (select public.process_client_scope() ids) scope
    where t.id=_task_id and case when scope.ids is not null
      then not t.is_demo and t.client_id=any(scope.ids)
      else public.has_role(auth.uid(),'admin') or t.assignee_id=auth.uid() or t.created_by=auth.uid()
        or exists(select from public.task_collaborators tc where tc.task_id=t.id and tc.collaborator_id=auth.uid())
        or exists(select from public.subtasks s where s.task_id=t.id and s.assignee_id=auth.uid())
      end
  )
$$;

-- Restrictive policies also cover older permissive policies. WITH CHECK sees
-- the new client on a move, not the old client looked up by task ID.
create policy process_scope_boundary on public.tasks as restrictive for all to authenticated
  using ((select public.process_client_scope()) is null or
    (not is_demo and client_id=any((select public.process_client_scope())::uuid[])))
  with check ((select public.process_client_scope()) is null or
    (not is_demo and client_id=any((select public.process_client_scope())::uuid[])));

-- Related data can have its own permissive policies, even for direct queries.
do $$
declare rel text;
begin
  foreach rel in array array['subtasks','task_collaborators','comments','attachments','task_history',
    'task_tag_links','task_interruptions','task_due_date_changes','subtask_attachments',
    'comment_attachments','user_task_order','receivable_task_links','notifications'] loop
    if to_regclass('public.'||rel) is null then continue; end if;
    execute format('alter table public.%I enable row level security',rel);
    execute format('create policy process_scope_boundary on public.%I as restrictive for all to authenticated
      using ((select public.process_client_scope()) is null or public.can_view_task(task_id))
      with check ((select public.process_client_scope()) is null or public.can_view_task(task_id))',rel);
  end loop;
end $$;
do $$ begin
  if to_regclass('public.subtask_due_date_changes') is not null then
    create policy process_subtask_dates on public.subtask_due_date_changes as restrictive for all to authenticated
      using ((select public.process_client_scope()) is null or exists(
        select from public.subtasks s where s.id=subtask_id and public.can_view_task(s.task_id)));
  end if;
  if to_regclass('public.subtask_attachments') is not null then
    create policy process_subtask_parent on public.subtask_attachments as restrictive for all to authenticated
      using ((select public.process_client_scope()) is null or exists(
        select from public.subtasks s where s.id=subtask_id and s.task_id=subtask_attachments.task_id));
  end if;
  if to_regclass('public.comment_attachments') is not null then
    create policy process_comment_parent on public.comment_attachments as restrictive for all to authenticated
      using ((select public.process_client_scope()) is null or exists(
        select from public.comments c where c.id=comment_id and c.task_id=comment_attachments.task_id));
  end if;
end $$;

-- No access to client administration through a processes-only account. A
-- separate grant to another module keeps its own client selectors unchanged.
create policy process_client_list on public.clients as restrictive for select to authenticated
  using (not (select public.process_only_user()) or (select public.process_client_scope()) is null
    or id=any((select public.process_client_scope())::uuid[]));
create policy process_no_client_insert on public.clients as restrictive for insert to authenticated
  with check (not (select public.process_only_user()));
create policy process_no_client_update on public.clients as restrictive for update to authenticated
  using (not (select public.process_only_user()));
create policy process_no_client_delete on public.clients as restrictive for delete to authenticated
  using (not (select public.process_only_user()));
create policy process_client_files on public.client_files as restrictive for all to authenticated
  using ((select public.process_client_scope()) is null or (select public.has_app_permission('clients'))
    or client_id=any((select public.process_client_scope())::uuid[]));

-- Several older operational tables grant all signed-in users access. Limit
-- these existing RLS policies only for collaborators with the tasks-only menu.
do $$
declare rel text;
begin
  for rel in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind='r' and c.relrowsecurity
      and (c.relname ~ '^(billing_|waste_|outsourced_|finance_|iso_|onedrive_)'
        or c.relname in ('client_branches','client_departments','client_department_employees',
          'client_documents','client_notes','client_note_attachments','client_invoices',
          'client_historical_bulletins','enterprise_finance_accounts','receivable_task_links'))
  loop
    execute format('create policy process_only_boundary on public.%I as restrictive for all to authenticated
      using (not (select public.process_only_user())) with check (not (select public.process_only_user()))',rel);
  end loop;
end $$;

-- Validate the storage object itself, including signed URL creation. UUIDs
-- are compared as text so malformed paths cannot raise cast exceptions.
create function public.process_file_allowed(path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when split_part(path,'/',1)='notes' then not public.process_only_user()
    when scope.ids is null then true
    when split_part(path,'/',1)='clients' then public.has_app_permission('clients') or exists(
      select from unnest(scope.ids) c where c::text=split_part(path,'/',2))
    else exists(select from public.tasks t where t.id::text=split_part(path,'/',1)
      and not t.is_demo and t.client_id=any(scope.ids))
  end from (select public.process_client_scope() ids) scope
$$;
revoke all on function public.process_file_allowed(text) from public, anon;
grant execute on function public.process_file_allowed(text) to authenticated,service_role;
create policy process_storage_boundary on storage.objects as restrictive for all to authenticated
  using (case when bucket_id='task-attachments' then public.process_file_allowed(name)
    else not (select public.process_only_user()) end)
  with check (case when bucket_id='task-attachments' then public.process_file_allowed(name)
    else not (select public.process_only_user()) end);

notify pgrst, 'reload schema';
commit;

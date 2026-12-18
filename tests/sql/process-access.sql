set role service_role;
do $$
begin
  begin
    perform public.save_process_access(pg_temp.uid(1),pg_temp.uid(4),'collaborator',array['tasks'],array[pg_temp.uid(20)]);
    raise exception 'non-admin accepted';
  exception when raise_exception then if sqlerrm <> 'Acesso administrativo inválido.' then raise; end if; end;
  begin
    perform public.save_process_access(pg_temp.uid(2),pg_temp.uid(1),'collaborator',array['tasks'],array[pg_temp.uid(23)]);
    raise exception 'demo accepted';
  exception when raise_exception then if sqlerrm not like 'Escolha clientes%' then raise; end if; end;
  perform public.save_process_access(pg_temp.uid(2),pg_temp.uid(1),'collaborator',array['tasks'],array[pg_temp.uid(20),pg_temp.uid(21)]);
end $$;
reset role;
do $$ begin
  assert (select count(*)=1 from project_mail.open_tasks where assignee_id=pg_temp.uid(1)), 'mail must exclude denied, unlinked tasks';
  assert not has_function_privilege('authenticated','public.save_process_access(uuid,uuid,text,text[],uuid[])','execute');
end $$;
set role authenticated;
do $$
begin
  perform set_config('test.user',pg_temp.uid(1)::text,false);
  assert public.process_only_user();
  assert (select count(*)=2 from public.clients);
  assert (select count(*)=2 from public.tasks);
  assert public.can_view_task(pg_temp.uid(40)), 'another owner in allowed client';
  assert not public.can_view_task(pg_temp.uid(42)), 'assignment cannot bypass restriction';
  assert (select count(*)=2 from public.subtasks);
  assert (select count(*)=2 from public.subtask_due_date_changes);
  assert (select count(*)=2 from public.subtask_attachments);
  assert (select count(*)=2 from public.comment_attachments);
  assert (select count(*)=2 from public.comments);
  assert (select count(*)=2 from public.attachments);
  assert (select count(*)=2 from public.notifications);
  assert (select count(*)=2 from public.task_collaborators);
  assert (select count(*)=2 from public.client_files);
  assert (select count(*)=4 from storage.objects);
  assert (select count(*)=0 from public.client_documents);
  update public.tasks set title='Gerenciado' where id=pg_temp.uid(40);
  assert found, 'cannot update authorized task';
  update public.tasks set title='blocked' where id=pg_temp.uid(42);
  assert not found;
  update public.clients set name='blocked';
  assert not found;
  insert into public.tasks(title,client_id) values ('Novo',pg_temp.uid(20));
  begin
    update public.tasks set client_id=pg_temp.uid(22) where id=pg_temp.uid(40);
    raise exception 'move allowed';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.tasks(title) values ('Sem cliente');
    raise exception 'unlinked task allowed';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.tasks(title,client_id) values ('Inválido',pg_temp.uid(22));
    raise exception 'unauthorized creation allowed';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.comments values(pg_temp.uid(99),pg_temp.uid(42));
    raise exception 'unauthorized comment allowed';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects values('task-attachments',pg_temp.uid(42)::text||'/fake');
    raise exception 'unauthorized storage upload allowed';
  exception when insufficient_privilege then null; end;
  perform set_config('test.user',pg_temp.uid(3)::text,false);
  assert (select count(*)=1 from public.tasks where id=pg_temp.uid(42)), 'portal missing own task';
  assert (select count(*)=1 from public.tasks), 'portal sees other tasks';
  perform set_config('test.user',pg_temp.uid(2)::text,false);
  assert (select count(*)=6 from public.tasks), 'admin lost access';
end $$;
reset role;
select public.save_process_access(pg_temp.uid(2),pg_temp.uid(1),'collaborator',array['tasks','clients'],array[pg_temp.uid(21)]);
set role authenticated;
do $$ begin
  perform set_config('test.user',pg_temp.uid(1)::text,false);
  assert (select count(*)=1 from public.tasks), 'revocation failed';
  assert (select count(*)=3 from public.clients), 'independent client management permission lost';
end $$;
reset role;
select public.save_process_access(pg_temp.uid(2),pg_temp.uid(1),'collaborator',array['clients'],null);
set role authenticated;
do $$ begin
  assert (select count(*)=0 from public.tasks), 'disabling the module widened access';
end $$;
reset role;
select public.save_process_access(pg_temp.uid(2),pg_temp.uid(1),'collaborator',array['tasks'],null);
set role authenticated;
do $$ begin
  assert (select count(*)=5 from public.tasks), 'participation rules not restored';
  raise notice 'OK: client scope';
end $$;

reset role;
-- Reuse the isolated process scope database. No remote data.
alter table public.profiles add column email text;
alter table public.subtasks add primary key(id), add column title text;
alter table public.notifications add column type text, add column title text, add column body text,
  add column is_read boolean default false;
drop policy legacy on public.notifications;
create policy own_inbox on public.notifications for select to authenticated using(user_id=auth.uid());
insert into auth.users(id,email) select pg_temp.uid(i),'staff'||i||'@example.invalid' from generate_series(8,10) i;
insert into public.profiles select id,email,true from auth.users where id in(pg_temp.uid(8),pg_temp.uid(9),pg_temp.uid(10));
insert into public.user_roles select pg_temp.uid(i),'collaborator' from generate_series(8,10) i;
insert into public.user_permissions(user_id,permissions,task_client_ids)
  select pg_temp.uid(i),array['tasks'],case when i=10 then array[pg_temp.uid(21)] end from generate_series(8,10) i;
\ir ../../supabase/migrations/20261218213000_subtask_assignees.sql
begin;
set local role authenticated;
do $$
declare
  creator uuid:=pg_temp.uid(2);
  a uuid:=pg_temp.uid(8);
  b uuid:=pg_temp.uid(9);
  c uuid:=pg_temp.uid(10);
  parent uuid:=pg_temp.uid(40);
  first_step uuid:=pg_temp.uid(71);
  second_step uuid:=pg_temp.uid(72);
  blocked uuid;
begin
  perform set_config('test.user',creator::text,true);
  assert not exists(select from public.notifications where type='subtask_assignment');
  assert (select count(*)=3 from public.eligible_subtask_assignees(pg_temp.uid(20)) where eligible_subtask_assignees in(a,b,creator));
  assert not exists(select from public.eligible_subtask_assignees(pg_temp.uid(20)) where eligible_subtask_assignees=c);
  insert into public.subtasks(id,task_id,title,assignee_ids) values
    (first_step,parent,'<p>Verificar contrato</p>',array[a,b,b,creator]),
    (second_step,parent,'Emitir certidão',array[b]);
  assert (select assignee_id=a and assignee_ids=array[a,b,creator] from public.subtasks where id=first_step);
  assert not exists(select from public.notifications where type='subtask_assignment'), 'no self or broadcast notification';
  perform set_config('test.user',a::text,true);
  assert public.can_view_task(parent);
  assert (select count(*)=1 and bool_and(subtask_id=first_step and body like '%Verificar contrato%' and body not like '%<p>%')
    from public.notifications where type='subtask_assignment');
  perform set_config('test.user',b::text,true);
  assert public.can_view_task(parent),'secondary assignee must see the task';
  assert (select count(*)=2 from public.notifications where type='subtask_assignment');
  begin
    delete from public.subtasks where id=first_step;
    raise exception 'secondary assignee should not delete a delegated subtask';
  exception when insufficient_privilege then null;
  end;
  perform set_config('test.user',c::text,true);
  assert not public.can_view_task(parent);
  assert not exists(select from public.notifications where type='subtask_assignment');
  perform set_config('test.user',creator::text,true);
  foreach blocked in array array[c,pg_temp.uid(3),pg_temp.uid(4),pg_temp.uid(5),pg_temp.uid(6),pg_temp.uid(7)] loop
    begin
      update public.subtasks set assignee_ids=array[a,b,blocked] where id=first_step;
      raise exception 'invalid assignee accepted';
    exception when insufficient_privilege then null;
    end;
  end loop;
end $$;
reset role;
update public.notifications set is_read=true where subtask_id=pg_temp.uid(71);
update public.subtasks set title='Revisão',assignee_ids=array[pg_temp.uid(9),pg_temp.uid(8)] where id=pg_temp.uid(71);
do $$ begin
  assert (select count(*)=2 and bool_and(is_read) from public.notifications where subtask_id=pg_temp.uid(71)),
    'saving or reordering should not reopen read notifications';
  update public.subtasks set assignee_ids=array[pg_temp.uid(9)] where id=pg_temp.uid(71);
  assert (select count(*)=1 and bool_and(user_id=pg_temp.uid(9)) from public.notifications where subtask_id=pg_temp.uid(71));
  perform set_config('test.user',pg_temp.uid(8)::text,true);
  assert not public.can_view_task(pg_temp.uid(40)), 'removed assignee no longer participates';
  perform set_config('test.user',pg_temp.uid(2)::text,true);
  update public.subtasks set assignee_ids=array[pg_temp.uid(9),pg_temp.uid(8)] where id=pg_temp.uid(71);
  assert (select count(*)=1 and bool_and(user_id=pg_temp.uid(8)) from public.notifications where not is_read and subtask_id=pg_temp.uid(71));
  update public.subtasks set assignee_ids='{}' where id=pg_temp.uid(71);
  assert (select assignee_id is null from public.subtasks where id=pg_temp.uid(71));
  assert not exists(select from public.notifications where subtask_id=pg_temp.uid(71));
  assert (select assignee_id=pg_temp.uid(1) and assignee_ids is null from public.subtasks where id=pg_temp.uid(50));
  update public.subtasks set assignee_ids=array[pg_temp.uid(1),pg_temp.uid(8)] where id=pg_temp.uid(50);
  assert (select count(*)=1 and bool_and(user_id=pg_temp.uid(8)) from public.notifications where subtask_id=pg_temp.uid(50)),
    'keep legacy primary without repeating an old alert';
  update public.subtasks set assignee_id=pg_temp.uid(9) where id=pg_temp.uid(50);
  assert (select assignee_ids=array[pg_temp.uid(9),pg_temp.uid(8)] from public.subtasks where id=pg_temp.uid(50)),
    'a legacy update cannot wipe the secondary participants';
  assert (select count(*)=2 from public.notifications where subtask_id=pg_temp.uid(50));
  update public.subtasks set assignee_ids=array[pg_temp.uid(1),pg_temp.uid(10)] where id=pg_temp.uid(51);
  assert (select count(*)=1 and bool_and(user_id=pg_temp.uid(10)) from public.notifications where subtask_id=pg_temp.uid(51)),
    'the scoped user is eligible for their own company';
  insert into public.subtasks(id,task_id,title,assignee_id) values(pg_temp.uid(73),pg_temp.uid(40),'Legado',pg_temp.uid(8));
  assert (select count(*)=1 from public.notifications where subtask_id=pg_temp.uid(73) and user_id=pg_temp.uid(8));
  delete from public.subtasks where id=pg_temp.uid(73);
  assert not exists(select from public.notifications where subtask_id=pg_temp.uid(73));
end $$;
rollback;
\echo 'PASS: subtask recipients, individual bells, access limits, deduplication, reassignment and legacy writes'

reset role;
alter table public.subtasks add column notes text, add column comment_id uuid;
alter table public.comments add column author_id uuid;
create table public.task_history(task_id uuid,user_id uuid);
create table public.task_interruptions(task_id uuid,user_id uuid);
\ir ../../supabase/migrations/20261218230000_individual_process_access.sql

begin;
-- Workers 8 and 9 have the same company. Only 8 previously subscribed to all publications.
update public.user_permissions set task_client_ids=array[pg_temp.uid(20)] where user_id in(pg_temp.uid(8),pg_temp.uid(9));
insert into project_mail.subscriptions select id,pg_temp.uid(20),email from auth.users where id=pg_temp.uid(8);
update project_mail.settings set enabled=true, subtask_emails_enabled=true;
select set_config('test.user',pg_temp.uid(2)::text,true);
insert into public.tasks(id,title,description,client_id,assignee_id,created_by,due_date,project_email_ready,client_portal_visible,client_document_request)
select pg_temp.uid(i),'Processo '||i,'GERAL',pg_temp.uid(20),pg_temp.uid(case i when 81 then 8 when 82 then 9 else 2 end),
    pg_temp.uid(2),now()-interval '5 days',false,true,true from generate_series(80,84) i;
insert into public.task_collaborators values
  (pg_temp.uid(80),pg_temp.uid(8)),(pg_temp.uid(80),pg_temp.uid(9)),(pg_temp.uid(81),pg_temp.uid(8));
insert into public.subtasks(id,task_id,title,notes,assignee_ids,due_date) values
  (pg_temp.uid(91),pg_temp.uid(80),'A','Somente 8',array[pg_temp.uid(8)],now()-interval '2 days'),
  (pg_temp.uid(92),pg_temp.uid(80),'B','Somente 9',array[pg_temp.uid(9)],now()+interval '1 day'),
  (pg_temp.uid(93),pg_temp.uid(80),'Ambos','Juntos',array[pg_temp.uid(8),pg_temp.uid(9)],null),
  (pg_temp.uid(94),pg_temp.uid(80),'Sem pessoa',null,'{}',now()-interval '1 day'),
  (pg_temp.uid(95),pg_temp.uid(83),'Só etapa','Somente 9',array[pg_temp.uid(9)],null);
insert into public.comments(id,task_id,author_id) values(pg_temp.uid(90),pg_temp.uid(80),pg_temp.uid(8));
insert into public.subtask_attachments values(pg_temp.uid(80),pg_temp.uid(91)),(pg_temp.uid(80),pg_temp.uid(92));
insert into public.subtask_due_date_changes values(pg_temp.uid(91)),(pg_temp.uid(92));
insert into storage.objects values
 ('task-attachments',pg_temp.uid(80)||'/subtasks/'||pg_temp.uid(91)||'/a'),
 ('task-attachments',pg_temp.uid(80)||'/subtasks/'||pg_temp.uid(92)||'/b'),
 ('task-attachments',pg_temp.uid(80)||'/comments/'||pg_temp.uid(90)||'/a'),
 ('task-attachments',pg_temp.uid(84)||'/private');
do $$begin assert not exists(select from project_mail.jobs), 'unfinished draft'; end$$;
update public.tasks set project_email_ready=true where not project_email_ready;
do $$
declare batch jsonb; msg jsonb; i jsonb; a uuid:=pg_temp.uid(8); b uuid:=pg_temp.uid(9);
begin
  assert not has_table_privilege('authenticated','project_mail.personal_logins','select');
  assert (select count(*)=2 from project_mail.company_tasks), 'standalone personal cards only';
  assert (select count(*)=2 from project_mail.jobs where audience='process'), 'no extra parent email or company broadcast';
  assert (select count(*)=5 from project_mail.jobs where audience='subtask');
  for msg in select * from jsonb_array_elements(public.claim_project_emails()||public.claim_project_emails()) loop
    i:=msg->'items'->0;
    if msg->>'audience'='process' then
      assert (i->>'individual')::boolean;
      assert (i->>'id')::uuid=pg_temp.uid(case when msg->>'recipientId'=a::text then 81 else 82 end);
    else
      assert not (i ? 'description') and i->>'step_notes' in ('Juntos','Somente '||case when msg->>'recipientId'=a::text then '8' else '9' end);
    end if;
    perform public.finish_project_email((msg->>'id')::uuid,1,'mock',null);
  end loop;
  assert (select count(*)=7 from project_mail.jobs where state='sent');
  perform project_mail.enqueue_summaries(); perform project_mail.enqueue_summaries();
  batch:=public.claim_project_emails();
  assert jsonb_array_length(batch)=3;
  for msg in select * from jsonb_array_elements(batch) loop
    assert jsonb_array_length(msg->'items')=1;
    if msg->>'audience'='subtask' then
      assert msg->>'recipientId'=a::text and msg#>>'{items,0,step_notes}'='Somente 8';
    else
      assert msg#>>'{items,0,id}'=pg_temp.uid(case when msg->>'recipientId'=a::text then 81 else 82 end)::text;
    end if;
    perform public.finish_project_email((msg->>'id')::uuid,1,'mock',null);
  end loop;
  insert into public.task_collaborators values(pg_temp.uid(82),a);
  assert (select count(*)=1 from project_mail.jobs where state='queued' and recipient_id=a);
  delete from public.task_collaborators where task_id=pg_temp.uid(82) and collaborator_id=a;
  assert public.claim_project_emails()='[]'::jsonb, 'removed before delivery';
  update public.tasks set assignee_id=b where id=pg_temp.uid(84);
  update public.tasks set assignee_id=pg_temp.uid(2) where id=pg_temp.uid(84);
  assert public.claim_project_emails()='[]'::jsonb, 'reassigned before delivery';
end $$;

set local role authenticated;
do $$
declare a uuid:=pg_temp.uid(8); b uuid:=pg_temp.uid(9); shared uuid:=pg_temp.uid(80);
begin
  perform set_config('test.user',a::text,true);
  assert public.individual_process_access();
  assert (select count(*)=2 from public.tasks);
  assert not public.can_view_task(pg_temp.uid(82)) and not public.can_view_task(pg_temp.uid(83));
  assert (select count(*)=2 and bool_and(title in ('A','Ambos')) from public.subtasks);
  assert (select count(*)=2 from public.notifications where type='subtask_assignment');
  assert (select count(*)=1 and bool_and(subtask_id=pg_temp.uid(91)) from public.subtask_attachments);
  assert (select count(*)=1 from public.subtask_due_date_changes);
  assert (select count(*)=2 from storage.objects where name like shared||'/%');
  assert not exists(select from storage.objects where name like pg_temp.uid(84)||'/%');
  update public.subtasks set done=true where id=pg_temp.uid(92);
  assert not found, 'cannot alter B';
  update public.subtasks set done=true where id=pg_temp.uid(91);
  assert found;
  begin
    insert into public.task_collaborators values(pg_temp.uid(82),a);
    raise exception 'self enrollment';
  exception when insufficient_privilege then null; end;
  begin
    update public.subtasks set assignee_ids=array[a,b] where id=pg_temp.uid(91);
    raise exception 'cannot forward a step';
  exception when insufficient_privilege then null; end;
  begin
    update public.tasks set assignee_id=a where id=shared;
    raise exception 'cannot take over a shared card';
  exception when insufficient_privilege then null; end;
  begin
    update public.tasks set client_portal_visible=false where id=shared;
    raise exception 'individual cannot change publication for the whole client';
  exception when insufficient_privilege then null; end;
  perform set_config('test.user',b::text,true);
  assert (select count(*)=3 from public.tasks);
  assert public.can_view_task(pg_temp.uid(83)) and not public.can_view_task(pg_temp.uid(81));
  assert (select count(*)=3 and bool_and(title in ('B','Ambos','Só etapa')) from public.subtasks);
  assert (select count(*)=1 and bool_and(subtask_id=pg_temp.uid(92)) from public.subtask_attachments);
  assert (select count(*)=1 from storage.objects where name like shared||'/%');
  assert not exists(select from public.comments where task_id=shared);
  perform set_config('test.user',pg_temp.uid(2)::text,true);
  assert not public.individual_process_access();
  assert (select count(*)=4 from public.subtasks where task_id=shared);
  update public.subtasks set assignee_ids='{}' where id=pg_temp.uid(95);
  perform set_config('test.user',b::text,true);
  assert not public.can_view_task(pg_temp.uid(83)), 'sole step removed';
end $$;
rollback;
\echo 'PASS: scoped A/B cards, steps, files, old subscription, reassignment and mail privacy'

-- Local test schema: mirror the live database, where the old table did not exist.
reset role;
drop table public.subtask_attachments;
alter table storage.objects add column owner_id text;
\ir ../../supabase/migrations/20261218231000_process_step_documents.sql
begin;
update public.user_permissions set task_client_ids=array[pg_temp.uid(20)] where user_id in(pg_temp.uid(8),pg_temp.uid(9));
update project_mail.settings set enabled=true,subtask_emails_enabled=true;
select set_config('test.user',pg_temp.uid(2)::text,true);
insert into public.subtasks(id,task_id,title,assignee_ids,document_request,notes) values
  (pg_temp.uid(71),pg_temp.uid(40),'Etapa A',array[pg_temp.uid(8)],'Licença A','Só A'),
  (pg_temp.uid(72),pg_temp.uid(40),'Etapa B',array[pg_temp.uid(9)],null,'Só B'),
  (pg_temp.uid(73),pg_temp.uid(40),'Comum',array[pg_temp.uid(8),pg_temp.uid(9)],'Pedido comum',null);
do $$
declare msg jsonb; batch jsonb;
begin
  update public.subtasks set document_request='Laudo B' where id=pg_temp.uid(72);
  batch:=public.claim_project_emails();
  assert jsonb_array_length(batch)=4,'pending assignment already includes new request';
  for msg in select * from jsonb_array_elements(batch) loop
    assert msg#>>'{items,0,document_request}' in ('Pedido comum',
      case when msg->>'recipientId'=pg_temp.uid(8)::text then 'Licença A' else 'Laudo B' end);
    perform public.finish_project_email((msg->>'id')::uuid,1,'fake-provider',null);
  end loop;
  update public.subtasks set document_request='Nova certidão B' where id=pg_temp.uid(72);
  update public.subtasks set document_request='Nova certidão B' where id=pg_temp.uid(72);
  batch:=public.claim_project_emails();
  assert jsonb_array_length(batch)=1 and batch#>>'{0,items,0,document_request}'='Nova certidão B'
    and batch#>>'{0,recipientId}'=pg_temp.uid(9)::text;
  perform public.finish_project_email((batch->0->>'id')::uuid,1,'fake-provider',null);
end $$;
set local role authenticated;
do $$
declare a uuid:=pg_temp.uid(8); b uuid:=pg_temp.uid(9); boss uuid:=pg_temp.uid(2);
  parent uuid:=pg_temp.uid(40); sa uuid:=pg_temp.uid(71); sb uuid:=pg_temp.uid(72); both_id uuid:=pg_temp.uid(73);
  pa text:=parent||'/subtasks/'||sa||'/ref.pdf'; pb text:=parent||'/subtasks/'||sb||'/b.pdf';
  ps text:=parent||'/subtasks/'||both_id||'/reply.pdf'; rid uuid;
begin
  assert not has_table_privilege('anon','public.subtask_attachments','select');
  -- Ordinary user, two files in one step, without a request or parent upload.
  perform set_config('test.user',pg_temp.uid(1)::text,true);
  assert not public.individual_process_access();
  insert into storage.objects values ('task-attachments',pa,auth.uid()::text),('task-attachments',pa||'2',auth.uid()::text);
  insert into public.subtask_attachments(subtask_id,task_id,file_name,storage_path,uploaded_by)
    values(sa,parent,'referência',pa,auth.uid()),(sa,parent,'segunda',pa||'2',auth.uid());
  perform set_config('test.user',a::text,true);
  assert (select count(*)=2 from public.subtask_attachments where subtask_id=sa);
  assert not exists(select from public.notifications where type='step_document_requested' and subtask_id=sb);
  begin
    update public.subtasks set document_request='Reescrever pedido' where id=sa;
    raise exception 'modified request';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects values('task-attachments',pb,a::text);
    raise exception 'foreign upload';
  exception when insufficient_privilege then null; end;
  delete from storage.objects where name=pa;
  assert not found,'cannot remove reference';
  select document_request_id into rid from public.subtasks where id=both_id;
  insert into storage.objects values('task-attachments',ps,a::text);
  perform set_config('test.user',b::text,true);
  assert not exists(select from storage.objects where name=ps),'no read before reply registration';
  perform set_config('test.user',a::text,true);
  begin
    insert into public.subtask_attachments(subtask_id,task_id,file_name,storage_path,uploaded_by)
      values(both_id,parent,'Resposta com formulário antigo',ps,a);
    raise exception 'private reply registered as a shared file';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.subtask_attachments(subtask_id,task_id,file_name,storage_path,uploaded_by,request_id)
      values(both_id,parent,'trocado',ps,a,gen_random_uuid());
    raise exception 'stale request';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.subtask_attachments(subtask_id,task_id,file_name,storage_path,uploaded_by,request_id)
      values(sa,parent,'trocado',ps,a,rid);
    raise exception 'wrong step';
  exception when insufficient_privilege then null; end;
  insert into public.subtask_attachments(subtask_id,task_id,file_name,storage_path,uploaded_by,request_id)
    values(both_id,parent,'Resposta A',ps,a,rid);
  assert (select count(*)=1 from public.subtask_attachments where request_id=rid);
  perform set_config('test.user',b::text,true);
  assert (select count(*)=1 from public.notifications where type='step_document_requested' and subtask_id=sb);
  assert not exists(select from public.subtask_attachments);
  assert not exists(select from storage.objects where name in(pa,ps));
  insert into storage.objects values('task-attachments',ps||'B',b::text);
  insert into public.subtask_attachments(subtask_id,task_id,file_name,storage_path,uploaded_by,request_id)
    values(both_id,parent,'Resposta B',ps||'B',b,rid);
  assert (select count(*)=1 from public.subtask_attachments where request_id=rid and uploaded_by=b);
  perform set_config('test.user',a::text,true);
  assert (select count(*)=1 from public.subtask_attachments where request_id=rid);
  assert not exists(select from storage.objects where name=ps||'B');
  perform set_config('test.user',boss::text,true);
  assert (select count(*)=4 from public.subtask_attachments);
  assert (select count(*)=2 from public.notifications where type='step_document_received' and subtask_id=both_id);
  update public.subtasks set document_request='Novo documento' where id=both_id;
  assert (select document_request_id<>rid from public.subtasks where id=both_id);
  update public.subtasks set assignee_ids=array[b] where id=sa;
  perform set_config('test.user',a::text,true);
  assert not exists(select from storage.objects where name=pa);
  perform set_config('test.user',pg_temp.uid(3)::text,true);
  assert not exists(select from public.subtasks where document_request is not null);
  assert not exists(select from public.subtask_attachments);
  assert not exists(select from storage.objects where name in(pa,ps));
end $$;
reset role;
do $$
declare
  a uuid:=pg_temp.uid(8); b uuid:=pg_temp.uid(9);
  parent uuid:=pg_temp.uid(40); step uuid:=pg_temp.uid(74);
  company uuid:=pg_temp.uid(20);
begin
  perform set_config('test.user',pg_temp.uid(2)::text,true);
  assert (select count(*)=2 and bool_and(r in (a,b)) from public.individual_document_recipients(company) r);
  assert not exists(select from public.individual_document_recipients(pg_temp.uid(21)) r where r in (a,b)), 'other company';
  insert into public.subtasks(id,task_id,title,assignee_ids,document_request,document_individual,due_date)
    values(step,parent,'Licença individual',array[a],'Só para Ana',true,now()+interval '5 days');
  assert (select count(*)=1 and bool_and(recipient_id=a) from project_mail.jobs where subtask_id=step);
  begin
    update public.subtasks set assignee_ids=array[a,b] where id=step;
    raise exception 'expanded private request';
  exception when insufficient_privilege then null; end;
  begin
    update public.subtasks set assignee_ids=array[b] where id=step;
    raise exception 'moved private request';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.subtasks(task_id,title,assignee_ids,document_request,document_individual,due_date)
      values(parent,'Pedido inválido',array[pg_temp.uid(1)],'Interno',true,now());
    raise exception 'internal staff as individual recipient';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.subtasks(task_id,title,assignee_ids,document_request,document_individual,due_date)
      values(parent,'Pedido inválido',array[a,b],'Dois',true,now());
    raise exception 'multiple private recipients';
  exception when insufficient_privilege then null; end;
  set local role authenticated;
  perform set_config('test.user',a::text,true);
  assert not exists(select from public.individual_document_recipients(company));
  assert exists(select from public.subtasks where id=step and document_individual);
  perform set_config('test.user',b::text,true);
  assert not exists(select from public.subtasks where id=step);
end $$;
rollback;
\echo 'PASS: references, requests, responses, normal users, ownership, private storage, bell and mail'

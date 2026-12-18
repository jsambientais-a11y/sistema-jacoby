begin;
do $$
declare
  member uuid := pg_temp.uid(1);
  boss uuid := pg_temp.uid(2);
  company uuid := pg_temp.uid(20);
  other uuid := pg_temp.uid(21);
  task uuid;
  batch jsonb;
  item jsonb;
begin
  assert not has_table_privilege('authenticated','project_mail.subscriptions','select');
  assert not has_function_privilege('anon','public.claim_project_emails()','execute');
  assert (select delivery_mode='process' from project_mail.settings);
  assert (select count(*)=1 from cron.jobs where name='jacoby-project-overdue' and schedule='0 11 * * *');
  insert into public.clients(id,name) values (other,'Outra empresa');
  update public.user_permissions set task_client_ids=array[company];
  insert into public.tasks(title,assignee_id,client_id,due_date,client_document_request,client_portal_visible)
    values ('Sem assinatura',boss,company,now()+interval '1 day',true,true),
           ('Outra empresa',member,other,now()-interval '3 days',true,true);
  assert not exists(select from project_mail.jobs);
  insert into project_mail.subscriptions select id,company,email from auth.users;
  assert (select count(*)=1 and bool_and(recipient_id=member) from project_mail.company_logins);
  delete from project_mail.subscriptions where user_id<>member;
  -- A different eligible account of the same company never receives a copy.
  update public.profiles set is_active=true where id=pg_temp.uid(6);
  insert into public.tasks(title,assignee_id,client_id,due_date)
    values ('Interna',boss,company,now()-interval '1 week');
  insert into public.tasks(title,description,assignee_id,client_id,due_date,client_document_request,project_email_ready)
    values ('Enviar documento','<p>Detalhes</p>',boss,company,now()-interval '2 days',true,false) returning id into task;
  update public.tasks set project_email_ready=true where id=task;
  perform project_mail.enqueue_summaries();
  assert not exists(select from project_mail.jobs), 'private tasks or on-time requests';
  update public.tasks set client_portal_visible=true where id=task;
  update public.tasks set client_portal_visible=true, title='Atualizada' where id=task;
  assert (select count(*)=1 and bool_and(user_id=member) from public.notifications);
  batch := public.claim_project_emails();
  assert jsonb_array_length(batch)=1 and batch->0->>'audience'='process';
  item := batch->0->'items'->0;
  assert item->>'email'='user1@example.invalid' and item->>'title'='Atualizada';
  assert item->>'description'='<p>Detalhes</p>' and item->>'days_late'='2';
  assert not (item ? 'assignee_id') and not (item ? 'person');
  perform public.finish_project_email((batch->0->>'id')::uuid,1,'isolated',null);
  insert into public.tasks(title,assignee_id,client_id,due_date,client_document_request,client_portal_visible,project_email_ready)
    values ('Rascunho publicado',member,company,now()-interval '1 day',true,true,false);
  assert public.claim_project_emails()='[]'::jsonb;
  update public.tasks set project_email_ready=true where project_email_ready=false;
  assert jsonb_array_length(public.claim_project_emails())=1;
  perform project_mail.enqueue_summaries();
  perform project_mail.enqueue_summaries();
  batch := public.claim_project_emails();
  assert jsonb_array_length(batch)=1 and jsonb_array_length(batch->0->'items')=2;
  assert (batch->0->>'summaryOn')::date=(now() at time zone 'America/Sao_Paulo')::date;
  assert (select bool_and(recipient_id=member and company_id=company and audience='process') and count(*)=3 from project_mail.jobs);
  perform public.finish_project_email((batch->0->>'id')::uuid,1,null,'network');
  update project_mail.jobs set next_attempt_at=now() where state='queued';
  update public.tasks set completed_at=now() where id=task;
  update public.tasks set client_document_submitted_at=now() where title='Rascunho publicado';
  assert public.claim_project_emails()='[]'::jsonb, 'completed/submitted before retry';
  insert into public.tasks(title,client_id,client_document_request,client_portal_visible)
    values ('Sem responsável',company,true,true);
  assert (select count(*)=1 from project_mail.jobs where state='queued');
  update auth.users set email='changed@example.invalid' where id=member;
  assert not exists(select from project_mail.company_logins);
  update auth.users set email='user1@example.invalid' where id=member;
  update public.user_permissions set task_client_ids=null where user_id=member;
  assert public.claim_project_emails()='[]'::jsonb, 'no delivery after removal of scope';
  assert (select count(*)=2 from project_mail.jobs where state='skipped');
  raise notice 'OK: one linked login, public requests, delayed publication, daily digest, scope removal';
end $$;
rollback;

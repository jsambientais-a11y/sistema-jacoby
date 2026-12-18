begin;
update project_mail.settings set delivery_mode='assignee';
do $$
declare
  a uuid := pg_temp.uid(1);
  b uuid := pg_temp.uid(2);
  t uuid;
  batch jsonb;
  msg jsonb;
  job_id uuid;
begin
  assert not has_function_privilege('authenticated','public.claim_project_emails()','execute');
  assert not has_function_privilege('anon','public.finish_project_email(uuid,integer,text,text)','execute');
  assert not has_schema_privilege('authenticated','project_mail','usage');
  assert has_function_privilege('service_role','public.claim_project_emails()','execute');
  assert (select count(*)=2 from cron.jobs);
  assert not exists (select from project_mail.jobs), 'old tasks cannot generate a new notification';
  perform project_mail.dispatch_pending();
  assert not exists(select from net.requests);

  insert into public.tasks(title,assignee_id,due_date,project_email_ready,client_id,column_id)
    values('Rascunho', a, now()-interval '2 days',false,pg_temp.uid(20),pg_temp.uid(30)) returning id into t;
  assert not exists(select from project_mail.jobs);
  update public.tasks set title='Documentos',project_email_ready=true where id=t;
  update public.tasks set project_email_ready=true where id=t;
  update public.tasks set title='Vistoria' where id=t;
  assert (select count(*)=1 from project_mail.jobs);
  perform project_mail.dispatch_pending();
  assert (select count(*)=1 from net.requests);
  batch := public.claim_project_emails();
  assert jsonb_array_length(batch)=1 and batch#>>'{0,items,0,title}'='Vistoria';
  assert batch#>>'{0,items,0,stage}'='Abertura de serviço' and batch#>>'{0,items,0,client}'='Empresa Exemplo';
  assert public.claim_project_emails()='[]'::jsonb, 'job already leased';
  job_id := (batch->0->>'id')::uuid;
  assert public.finish_project_email(job_id,1,null,'provider_429');
  assert public.claim_project_emails()='[]'::jsonb, 'retry without waiting';
  update project_mail.jobs set next_attempt_at=now() where id=job_id;
  batch := public.claim_project_emails();
  assert (batch->0->>'id')::uuid=job_id;
  assert not public.finish_project_email(job_id,1,'old',null), 'stale lease';
  assert public.finish_project_email(job_id,2,'ok',null);

  insert into public.tasks(title,assignee_id,due_date)
    select 'Restrita '||n,pg_temp.uid(n),now()-interval '1 day' from generate_series(3,7) n;
  assert public.claim_project_emails()='[]'::jsonb,'client, portal, disabled, banned or missing permission';

  insert into public.tasks(title,assignee_id,due_date) values
    ('Concluída',a,now()-interval '1 day'),('Lixeira',a,now()-interval '1 day'),
    ('Sem responsável',null,now()-interval '1 day'),('Troca',a,now()-interval '1 day');
  update public.tasks set status='done' where title='Concluída';
  update public.tasks set deleted_at=now() where title='Lixeira';
  update public.tasks set assignee_id=b where title='Troca';
  assert public.claim_project_emails()='[]'::jsonb,'reassigned or closed before dispatch';
  insert into public.tasks(title,assignee_id,due_date,project_email_ready) values('Inacabado',a,now()-interval '1 day',false);
  insert into public.tasks(title,assignee_id,is_demo,due_date) values('Demo',a,true,now()-interval '1 day');
  insert into public.tasks(title,assignee_id,due_date) values ('Hoje',a,now()),('Sem prazo',a,null),('Amanhã',a,now()+interval '1 day');
  batch:=public.claim_project_emails();
  assert jsonb_array_length(batch)=3;
  for msg in select * from jsonb_array_elements(batch) loop
    assert msg#>>'{items,0,urgency}' <> 'late';
    perform public.finish_project_email((msg->>'id')::uuid,1,'ok',null);
  end loop;
  update public.tasks set due_time='00:00' where title='Hoje';
  assert (select urgency='late' from project_mail.open_tasks where title='Hoje');
  update public.tasks set due_time=null where title='Hoje';

  perform project_mail.enqueue_summaries();
  perform project_mail.enqueue_summaries();
  assert (select count(*)=2 from project_mail.jobs where summary_on is not null);
  batch:=public.claim_project_emails();
  assert jsonb_array_length(batch)=2;
  for msg in select * from jsonb_array_elements(batch) loop
    if (msg#>>'{items,0,assignee_id}')::uuid=a then
      assert jsonb_array_length(msg->'items')=2 and msg#>>'{items,0,title}'='Antiga'
        and msg#>>'{items,1,title}'='Vistoria';
    else
      assert (msg#>>'{items,0,assignee_id}')::uuid=b and jsonb_array_length(msg->'items')=1 and msg#>>'{items,0,title}'='Troca';
    end if;
    perform public.finish_project_email((msg->>'id')::uuid,1,null,'network');
  end loop;
  update public.tasks set completed_at=now() where title='Troca';
  update public.user_permissions set permissions='{}' where user_id=a;
  update project_mail.jobs set next_attempt_at=now() where state='queued';
  assert public.claim_project_emails()='[]'::jsonb,'access revoked and task completed before retry';
  raise notice 'OK: project mail triggers, schedules, privacy, retries and summaries';
end $$;
rollback;

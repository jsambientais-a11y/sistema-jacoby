reset role;
alter table public.tasks add column description text, add column client_portal_visible boolean default false,
  add column client_document_request boolean default false, add column client_document_submitted_at timestamptz;
alter table public.subtasks add column due_date timestamptz, add column done boolean default false,
  add column completed_at timestamptz;
\ir ../../supabase/migrations/20261218203000_process_email_recipients.sql
\ir ../../supabase/migrations/20261218220000_subtask_emails.sql

begin;
do $$
declare
  a uuid:=pg_temp.uid(8);
  b uuid:=pg_temp.uid(9);
  boss uuid:=pg_temp.uid(2);
  parent uuid:=pg_temp.uid(40);
  first_step uuid:=pg_temp.uid(71);
  second_step uuid:=pg_temp.uid(72);
  shared_step uuid:=pg_temp.uid(73);
  batch jsonb;
  msg jsonb;
  item jsonb;
begin
  assert not has_table_privilege('authenticated','project_mail.subtask_items','select');
  assert not has_function_privilege('authenticated','public.claim_project_emails()','execute');
  assert not has_function_privilege('anon','project_mail.on_subtask_assignment()','execute');
  perform set_config('test.user',boss::text,true);
  update public.subtasks set due_date=now()-interval '2 days';
  update project_mail.settings set enabled=true;
  assert not (select subtask_emails_enabled from project_mail.settings);
  update project_mail.settings set subtask_emails_enabled=true;
  perform project_mail.enqueue_summaries();
  assert not exists(select from project_mail.jobs), 'no legacy replay';
  update public.tasks set title='A',project_email_ready=false,due_date=now()-interval '6 days' where id=parent;
  insert into public.subtasks(id,task_id,title,assignee_ids,due_date) values
    (first_step,parent,'Etapa A',array[a],now()-interval '2 days'),
    (second_step,parent,'Etapa B',array[b],now()+interval '1 day'),
    (shared_step,parent,'Compartilhada',array[b,a,a],now()-interval '1 day');
  assert not exists(select from project_mail.jobs), 'draft';
  update public.tasks set project_email_ready=true where id=parent;
  update public.subtasks set assignee_ids=array[a,b] where id=shared_step;
  update public.subtasks set title='Etapa A atualizada' where id=first_step;
  batch:=public.claim_project_emails();
  assert jsonb_array_length(batch)=4;
  assert public.claim_project_emails()='[]'::jsonb;
  for msg in select * from jsonb_array_elements(batch) loop
    item:=msg->'items'->0;
    assert jsonb_array_length(msg->'items')=1 and msg->>'audience'='subtask';
    assert item->>'recipient_id'=msg->>'recipientId' and item->>'process_title'='A';
    assert not (item ? 'description') and not (item ? 'assignee_ids');
    if item->>'recipient_id'=a::text then
      assert item->>'email'='staff8@example.invalid' and item->>'title' in ('Etapa A atualizada','Compartilhada');
    else
      assert item->>'email'='staff9@example.invalid' and item->>'title' in ('Etapa B','Compartilhada');
    end if;
    perform public.finish_project_email((msg->>'id')::uuid,1,'mock',null);
  end loop;
  -- Retries of the scheduler keep only the current person's overdue steps.
  perform project_mail.enqueue_summaries();
  perform project_mail.enqueue_summaries();
  batch:=public.claim_project_emails();
  assert jsonb_array_length(batch)=2;
  for msg in select * from jsonb_array_elements(batch) loop
    assert msg->>'summaryOn' is not null;
    if msg->>'recipientId'=a::text then
      assert jsonb_array_length(msg->'items')=2 and msg#>>'{items,0,days_late}'='2';
    else
      assert msg->>'recipientId'=b::text and jsonb_array_length(msg->'items')=1
        and msg#>>'{items,0,title}'='Compartilhada';
    end if;
    for item in select * from jsonb_array_elements(msg->'items') loop
      assert item->>'recipient_id'=msg->>'recipientId' and item->>'urgency'='late';
    end loop;
    perform public.finish_project_email((msg->>'id')::uuid,1,null,'network');
  end loop;
  update public.subtasks set done=true where id=first_step;
  update public.subtasks set assignee_ids=array[b] where id=shared_step;
  update public.user_permissions set task_client_ids=array[pg_temp.uid(21)] where user_id=b;
  update project_mail.jobs set next_attempt_at=now() where state='queued';
  assert public.claim_project_emails()='[]'::jsonb,'skip completed, removed and revoked on retry';
  assert (select count(*)=2 from project_mail.jobs where state='skipped');
  update public.user_permissions set task_client_ids=null where user_id=b;
  update public.subtasks set assignee_ids=array[a,b] where id=shared_step;
  batch:=public.claim_project_emails();
  assert jsonb_array_length(batch)=1 and batch#>>'{0,recipientId}'=a::text,'re-add only new person';
  perform public.finish_project_email((batch->0->>'id')::uuid,1,'mock',null);
  update public.subtasks set assignee_ids=array[a,b] where id=second_step;
  update public.subtasks set assignee_ids=array[b] where id=second_step;
  assert public.claim_project_emails()='[]'::jsonb,'unassigned before dispatch';
  update public.subtasks set assignee_ids=array[a,b] where id=second_step;
  update public.profiles set is_active=false where id=a;
  assert public.claim_project_emails()='[]'::jsonb,'inactive';
  update public.profiles set is_active=true where id=a;
  insert into public.subtasks(id,task_id,title,assignee_ids) values(pg_temp.uid(74),parent,'Sem prazo',array[a,b]);
  update public.tasks set completed_at=now() where id=parent;
  assert public.claim_project_emails()='[]'::jsonb,'closed parent';
  raise notice 'OK: per-step assignment, changes, drafts, privacy, rechecks and daily individual digests';
end $$;
rollback;
\echo 'PASS: individual step mail and digest isolation'

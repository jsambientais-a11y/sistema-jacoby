-- Manual activation in Jacoby ONLY, after both migrations, subscription and worker.
-- Both the Vault value and the Edge secret PROJECT_EMAIL_CRON_SECRET must already exist.
begin;
create extension if not exists pg_cron;
create extension if not exists pg_net;
do $$
begin
  if not exists (select from project_mail.settings where delivery_mode='process' and not enabled)
     or (select count(*) from project_mail.subscriptions)<>1
     or exists (select from project_mail.jobs where state in ('queued','sending')) then
    raise exception 'Verifique a assinatura exclusiva e as pendências antes de ativar os avisos';
  end if;
  if not exists (select from vault.decrypted_secrets where name='project_email_cron_secret'
      and length(decrypted_secret)>=32)
  then raise exception 'Chave de agendamento da Jacoby ausente no Vault'; end if;
  if coalesce(current_setting('cron.timezone',true),'GMT') not in ('UTC','GMT','Etc/UTC') then
    raise exception 'Verifique o fuso horário do pg_cron antes de ativar';
  end if;
end $$;

-- Do not store any key in cron.job, query text, or the frontend.
create or replace function project_mail.dispatch_pending() returns void
language plpgsql set search_path='' as $$
declare
  secret text;
begin
  if not exists(select from project_mail.settings where enabled)
    or not exists(select from project_mail.jobs where state in ('queued','sending') and next_attempt_at<=now())
  then return; end if;
  select decrypted_secret into secret from vault.decrypted_secrets where name='project_email_cron_secret';
  if secret is null or length(secret)<32 then return; end if;
  perform net.http_post(
    url:='https://ikdmfungulmgwvknramd.supabase.co/functions/v1/send-project-emails',
    headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||secret),
    body:='{}'::jsonb, timeout_milliseconds:=120000
  );
end $$;
revoke all on function project_mail.dispatch_pending() from public, anon, authenticated;

-- 11:00 UTC = 08:00 in São Paulo. No summaries are created when the list is empty.
select cron.schedule('jacoby-project-overdue','0 11 * * *',
  'select project_mail.enqueue_summaries(); select project_mail.dispatch_pending()');
select cron.schedule('jacoby-project-emails','* * * * *','select project_mail.dispatch_pending()');
update project_mail.settings set enabled=true;
do $$
begin
  if (select count(*) from project_mail.company_logins)<>1 then
    raise exception 'O acesso selecionado não está habilitado para os avisos da empresa';
  end if;
end $$;
commit;

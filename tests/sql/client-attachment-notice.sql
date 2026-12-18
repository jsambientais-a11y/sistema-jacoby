\set ON_ERROR_STOP on
-- Extends the isolated portal fixture after the submission and reopening tests.
ALTER TABLE public.clients ADD COLUMN is_demo boolean DEFAULT false;
ALTER TABLE public.attachments ADD COLUMN file_name text;
ALTER TABLE auth.users ADD COLUMN email text, ADD COLUMN email_confirmed_at timestamptz DEFAULT now(),
  ADD COLUMN deleted_at timestamptz;
ALTER TABLE public.tasks ADD COLUMN project_email_ready boolean DEFAULT true, ADD COLUMN status_id uuid;
CREATE TABLE public.task_statuses(id uuid PRIMARY KEY,is_completed boolean);
CREATE SCHEMA project_mail;
CREATE TABLE project_mail.subscriptions(user_id uuid, company_id uuid, login_email text);
ALTER TABLE public.user_permissions ADD COLUMN task_client_ids uuid[];
CREATE FUNCTION public.process_client_scope() RETURNS uuid[] LANGUAGE sql AS $$
  SELECT task_client_ids FROM public.user_permissions WHERE user_id=auth.uid() AND 'tasks'=ANY(permissions)
$$;
GRANT INSERT ON public.attachments TO authenticated;
\ir ../../supabase/migrations/20261218210000_client_attachment_notice.sql

BEGIN;
\set scoped '00000000-0000-4000-8000-000000000004'
UPDATE auth.users SET email='member@example.invalid' WHERE id=:'scoped';
INSERT INTO project_mail.subscriptions VALUES(:'scoped',:'customer','member@example.invalid');
UPDATE user_permissions SET task_client_ids=ARRAY[:'customer'::uuid],permissions=ARRAY['tasks'] WHERE user_id=:'scoped';
INSERT INTO storage.objects(bucket_id,name,owner_id,created_at) VALUES
  ('task-attachments',:'task'||'/interno',:'staff',now()),
  ('task-attachments',:'task'||'/outra',:'other',now()),
  ('task-attachments',:'task'||'/inativo',:'inactive',now()),
  ('task-attachments',:'task'||'/antigo',:'actor',now()-interval '2 days'),
  ('task-attachments',:'task'||'/errado',:'other',now()),
  ('task-attachments',:'task'||'/ok',:'actor',now()),
  ('task-attachments',:'task'||'/ok2',:'actor',now()),
  ('task-attachments',:'task'||'/escopo',:'scoped',now());
CREATE FUNCTION pg_temp.attach(actor uuid,task uuid,filename text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  INSERT INTO public.attachments(task_id,uploaded_by,storage_path,file_name)
    VALUES(task,actor,task::text||'/'||filename,filename);
END $$;
SET ROLE authenticated;
SELECT pg_temp.attach(:'staff',:'task','interno'), pg_temp.attach(:'other',:'task','outra'),
  pg_temp.attach(:'inactive',:'task','inativo'), pg_temp.attach(:'actor',:'task','antigo'),
  pg_temp.attach(:'actor',:'task','errado'), pg_temp.attach(:'actor',:'task','inexistente');
SELECT set_config('request.jwt.claim.sub',:'staff',true);
INSERT INTO attachments(task_id,uploaded_by,storage_path,file_name) VALUES (:'task',:'actor',:'task'||'/ok','ok');
RESET ROLE;
SELECT pg_temp.assert_true(NOT EXISTS(SELECT FROM notifications WHERE type='document_attached'),
  'no wrong company, staff, inactive, stale, missing, mismatched or forged uploads');
SET ROLE authenticated;
SELECT pg_temp.attach(:'actor',:'task','ok');
SELECT pg_temp.assert_true(NOT EXISTS(SELECT FROM notifications WHERE type='document_attached'),'sender cannot see internal alert');
RESET ROLE;
SELECT pg_temp.assert_true((SELECT count(*)=1 AND bool_and(user_id=:'juliana' AND NOT is_read
  AND body='Cliente de teste · Certidão conferida · ok') FROM notifications WHERE type='document_attached'),
  'immediate notice to the correct login');
SELECT pg_temp.assert_true((SELECT client_document_submitted_at IS NULL AND status='todo' FROM tasks WHERE id=:'task'),
  'upload is not submission');
UPDATE notifications SET is_read=true WHERE type='document_attached';
SET ROLE authenticated;
SELECT pg_temp.attach(:'actor',:'task','ok2');
RESET ROLE;
SELECT pg_temp.assert_true((SELECT count(*)=1 AND bool_and(NOT is_read AND body LIKE '%ok2')
  FROM notifications WHERE type='document_attached'),'multiple attachments refresh one notice');
SET ROLE authenticated;
SELECT public.submit_client_document_request(:'task');
SELECT pg_temp.attach(:'actor',:'task','ok2');
RESET ROLE;
SELECT pg_temp.assert_true(NOT EXISTS(SELECT FROM notifications WHERE type='document_attached')
  AND (SELECT count(*)=2 FROM notifications WHERE user_id=:'juliana' AND task_id=:'task' AND type='document_submitted'),
  'only final receipt remains for each cycle');
UPDATE tasks SET client_portal_visible=false WHERE id=:'task';
SELECT pg_temp.attach(:'scoped',:'task','escopo');
SELECT pg_temp.assert_true(NOT EXISTS(SELECT FROM notifications WHERE type='document_attached'),'private task');
UPDATE tasks SET client_portal_visible=true WHERE id=:'task';
SELECT pg_temp.attach(:'scoped',:'task','escopo');
SELECT pg_temp.assert_true((SELECT count(*)=1 FROM notifications WHERE type='document_attached' AND user_id=:'juliana'),
  'selected scoped process login also triggers the alert');
UPDATE tasks SET client_portal_visible=false WHERE id=:'task';
SELECT pg_temp.assert_true(NOT EXISTS(SELECT FROM notifications WHERE type='document_attached'),'hidden request clears notice');
UPDATE tasks SET client_portal_visible=true WHERE id=:'task';
UPDATE user_permissions SET task_client_ids='{}' WHERE user_id=:'scoped';
SELECT pg_temp.attach(:'scoped',:'task','escopo');
SELECT pg_temp.assert_true(NOT EXISTS(SELECT FROM notifications WHERE type='document_attached'),'revoked scope');
ROLLBACK;
\echo 'PASS: immediate upload notification, scoped access, isolation and single final receipt'

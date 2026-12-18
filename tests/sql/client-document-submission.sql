\set ON_ERROR_STOP on
\set task '30000000-0000-4000-8000-000000000002'
\set customer '10000000-0000-4000-8000-000000000001'
\set juliana 'b2f6e43d-ce24-4de2-a770-0548793cc180'
\set actor '00000000-0000-4000-8000-000000000002'
\set staff '00000000-0000-4000-8000-000000000001'
\set other '00000000-0000-4000-8000-000000000003'
\set colleague '00000000-0000-4000-8000-000000000006'
\set inactive '00000000-0000-4000-8000-000000000007'
INSERT INTO auth.users(id) VALUES (:'juliana');
INSERT INTO profiles(id) VALUES (:'juliana');
INSERT INTO user_roles VALUES (:'juliana','admin');
INSERT INTO clients VALUES (:'customer','Cliente de teste');
INSERT INTO tasks(id,client_id,title,client_document_request,client_portal_visible)
  VALUES (:'task',:'customer','Certidão',true,true);
CREATE FUNCTION pg_temp.expect_refusal(actor uuid, task uuid, expected text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', actor::text, true);
  BEGIN
    PERFORM public.submit_client_document_request(task);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM LIKE expected THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'Expected refusal: %',expected;
END $$;
SET ROLE authenticated;
SELECT pg_temp.expect_refusal(:'actor',:'task','Anexe%');
SELECT pg_temp.expect_refusal(:'staff',:'task','Esta solicitação%');
SELECT pg_temp.expect_refusal(:'other',:'task','Esta solicitação%');
SELECT pg_temp.expect_refusal(:'inactive',:'task','Esta solicitação%');
RESET ROLE;
-- An internal reference, mismatched ownership, and a missing blob are not a response.
INSERT INTO attachments(task_id,uploaded_by,storage_path) VALUES
  (:'task',:'staff',:'task'||'/modelo.pdf'),(:'task',:'actor',:'task'||'/errado.pdf'),
  (:'task',:'actor',:'task'||'/resposta.pdf');
INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES
  ('task-attachments',:'task'||'/modelo.pdf',:'staff'),('task-attachments',:'task'||'/errado.pdf',:'staff');
SET ROLE authenticated;
SELECT pg_temp.expect_refusal(:'actor',:'task','Anexe%');
RESET ROLE;
INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES ('task-attachments',:'task'||'/resposta.pdf',:'actor');
UPDATE profiles SET is_active=false WHERE id=:'juliana';
SET ROLE authenticated;
SELECT pg_temp.expect_refusal(:'colleague',:'task','Anexe%');
SELECT pg_temp.expect_refusal(:'actor',:'task','Não foi possível avisar%');
RESET ROLE;
SELECT pg_temp.assert_true((SELECT client_document_submitted_at IS NULL FROM tasks WHERE id=:'task')
 AND (SELECT count(*)=2 FROM notifications WHERE task_id=:'task' AND type='document_request'),'failure keeps request pending');
UPDATE profiles SET is_active=true WHERE id=:'juliana';
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',:'actor',false);
SELECT public.submit_client_document_request(:'task') AS stamp \gset
SELECT pg_temp.assert_true(public.submit_client_document_request(:'task')=:'stamp'::timestamptz,'repeated submit is idempotent');
RESET ROLE;
UPDATE tasks SET title='Certidão conferida' WHERE id=:'task';
SELECT pg_temp.assert_true((SELECT status='todo' AND completed_at IS NULL AND client_document_submitted_at=:'stamp'::timestamptz
 FROM tasks WHERE id=:'task'),'client submission does not close internal task');
SELECT pg_temp.assert_true((SELECT count(*)=1 AND bool_and(user_id=:'juliana' AND type='document_submitted' AND NOT is_read
 AND body='Cliente de teste · Certidão') FROM notifications WHERE task_id=:'task'),'only one return, to Juliana, with context');
UPDATE tasks SET status='done' WHERE id=:'task';
SET ROLE authenticated;
SELECT pg_temp.expect_refusal(:'actor',:'task','Esta solicitação%');
RESET ROLE;
UPDATE tasks SET status='todo' WHERE id=:'task';
SELECT pg_temp.assert_true((SELECT client_document_submitted_at IS NULL FROM tasks WHERE id=:'task')
 AND (SELECT count(*)=2 FROM notifications WHERE task_id=:'task' AND type='document_request'),'reopen starts a new request');
SET ROLE authenticated;
SELECT pg_temp.expect_refusal(:'actor',:'task','Anexe%');
RESET ROLE;
\echo 'PASS: client document submission, isolation, receipt and reopening'

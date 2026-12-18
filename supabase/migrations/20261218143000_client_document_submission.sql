BEGIN;

-- A entrega do cliente não altera o status, a coluna ou a conclusão da tarefa interna.
-- Solicitações anteriores à migração aceitam arquivos já enviados pelo próprio cliente.
ALTER TABLE public.tasks
  ADD COLUMN client_document_requested_at timestamptz,
  ADD COLUMN client_document_submitted_at timestamptz;

CREATE FUNCTION public.track_portal_request_cycle()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  active_request boolean := NEW.client_id IS NOT NULL AND NEW.client_document_request
    AND NEW.client_portal_visible AND NOT coalesce(NEW.is_demo, false)
    AND NEW.deleted_at IS NULL AND NEW.completed_at IS NULL AND coalesce(NEW.status::text, '') <> 'done';
BEGIN
  IF TG_OP = 'INSERT' OR OLD.client_id IS DISTINCT FROM NEW.client_id OR
    (active_request AND (NOT OLD.client_document_request OR NOT OLD.client_portal_visible
      OR OLD.deleted_at IS NOT NULL OR OLD.completed_at IS NOT NULL OR OLD.status::text = 'done'
      OR coalesce(OLD.is_demo, false))) THEN
    NEW.client_document_requested_at := CASE WHEN active_request THEN now() END;
    NEW.client_document_submitted_at := NULL;
  ELSE
    NEW.client_document_requested_at := OLD.client_document_requested_at;
    -- As duas datas são controladas pelo servidor, inclusive em edições do Kanban.
    IF current_user IN ('anon','authenticated') THEN
      NEW.client_document_submitted_at := OLD.client_document_submitted_at;
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.track_portal_request_cycle() FROM PUBLIC;
CREATE TRIGGER track_portal_request_cycle BEFORE INSERT OR UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.track_portal_request_cycle();

-- Não recriar a pendência no sino quando a equipe editar uma entrega em conferência.
DROP TRIGGER task_document_request_notifications ON public.tasks;
CREATE TRIGGER task_document_request_notifications
  AFTER INSERT OR UPDATE OF client_id, client_document_request, client_portal_visible,
    status, completed_at, deleted_at, is_demo, title, due_date ON public.tasks
  FOR EACH ROW WHEN (NEW.client_document_submitted_at IS NULL)
  EXECUTE FUNCTION public.sync_task_document_request_notifications();

-- O aviso de conclusão só pode ser emitido pelo fluxo validado abaixo.
CREATE POLICY document_submission_server_only ON public.notifications
  AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (type <> 'document_submitted');

CREATE FUNCTION public.submit_client_document_request(target_task_id uuid)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  juliana constant uuid := 'b2f6e43d-ce24-4de2-a770-0548793cc180';
  request_row public.tasks%ROWTYPE;
  submitted_at timestamptz;
BEGIN
  SELECT t.* INTO request_row FROM public.tasks t
    JOIN public.client_user_links link ON link.client_id = t.client_id AND link.user_id = actor
    JOIN auth.users account ON account.id = actor
    JOIN public.profiles profile ON profile.id = actor AND profile.is_active
    WHERE t.id = target_task_id AND t.client_portal_visible AND t.client_document_request
      AND NOT coalesce(t.is_demo, false) AND t.deleted_at IS NULL AND t.completed_at IS NULL
      AND coalesce(t.status::text, '') <> 'done' AND public.has_role(actor, 'client'::public.app_role)
      AND (account.banned_until IS NULL OR account.banned_until <= now())
    FOR UPDATE OF t;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esta solicitação não está disponível para envio.';
  END IF;
  -- Um clique repetido ou duas abas não geram dois avisos.
  IF request_row.client_document_submitted_at IS NOT NULL THEN
    RETURN request_row.client_document_submitted_at;
  END IF;

  PERFORM 1 FROM public.attachments a
    JOIN storage.objects obj ON obj.bucket_id = 'task-attachments' AND obj.name = a.storage_path
    WHERE a.task_id = target_task_id AND a.uploaded_by = actor AND obj.owner_id = actor::text
      AND split_part(a.storage_path, '/', 1) = target_task_id::text
      AND (request_row.client_document_requested_at IS NULL OR
        (a.created_at >= request_row.client_document_requested_at AND obj.created_at >= request_row.client_document_requested_at))
    LIMIT 1 FOR SHARE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Anexe seu documento a esta solicitação antes de concluir o envio.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users u JOIN public.profiles p ON p.id = u.id
      WHERE u.id = juliana AND p.is_active AND (u.banned_until IS NULL OR u.banned_until <= now())
      AND public.has_role(u.id, 'admin'::public.app_role) AND NOT public.has_role(u.id, 'client'::public.app_role)) THEN
    RAISE EXCEPTION 'Não foi possível avisar a equipe Jacoby. O envio continua pendente.';
  END IF;

  UPDATE public.tasks SET client_document_submitted_at = now() WHERE id = target_task_id
    RETURNING client_document_submitted_at INTO STRICT submitted_at;
  DELETE FROM public.notifications WHERE task_id = target_task_id AND type = 'document_request';
  INSERT INTO public.notifications (user_id, task_id, type, title, body)
    VALUES (juliana, target_task_id, 'document_submitted', 'Cliente concluiu o envio de documentos',
      concat_ws(' · ', (SELECT name FROM public.clients WHERE id = request_row.client_id), request_row.title));
  RETURN submitted_at;
END $$;
REVOKE ALL ON FUNCTION public.submit_client_document_request(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_client_document_request(uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;

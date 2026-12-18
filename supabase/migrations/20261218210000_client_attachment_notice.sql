BEGIN;

-- One pending upload notice for the request. A new file raises it again, even
-- if the owner has already read it. Submission keeps its existing final receipt.
CREATE UNIQUE INDEX task_document_attached_once
  ON public.notifications (task_id,user_id) WHERE type='document_attached';
CREATE POLICY document_attachment_server_only ON public.notifications
  AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (type <> 'document_attached');

CREATE FUNCTION public.notify_client_document_attachment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  juliana constant uuid := 'b2f6e43d-ce24-4de2-a770-0548793cc180';
  details text;
BEGIN
  IF actor IS NULL OR NEW.uploaded_by IS DISTINCT FROM actor OR actor = juliana THEN
    RETURN NEW;
  END IF;

  -- The portal writes the object first, then the attachment. Require both to
  -- belong to the caller and the current request, including after reopening.
  SELECT concat_ws(' · ',c.name,t.title,NULLIF(left(NEW.file_name,160),''))
    INTO details
    FROM public.tasks t
    JOIN public.clients c ON c.id=t.client_id AND NOT c.is_demo
    JOIN auth.users u ON u.id=actor AND u.deleted_at IS NULL
      AND (u.banned_until IS NULL OR u.banned_until<=now())
    JOIN public.profiles p ON p.id=u.id AND p.is_active
    JOIN storage.objects obj ON obj.bucket_id='task-attachments' AND obj.name=NEW.storage_path
      AND obj.owner_id=actor::text AND split_part(obj.name,'/',1)=t.id::text
    LEFT JOIN public.task_statuses st ON st.id=t.status_id
    WHERE t.id=NEW.task_id AND t.client_document_request AND t.client_portal_visible
      AND t.project_email_ready AND t.client_document_submitted_at IS NULL
      AND NOT coalesce(t.is_demo,false) AND t.deleted_at IS NULL AND t.completed_at IS NULL
      AND t.status::text IS DISTINCT FROM 'done' AND NOT coalesce(st.is_completed,false)
      AND (t.client_document_requested_at IS NULL OR
        (NEW.created_at>=t.client_document_requested_at AND obj.created_at>=t.client_document_requested_at))
      AND (
        (public.has_role(actor,'client'::public.app_role) AND EXISTS (
          SELECT FROM public.client_user_links l WHERE l.user_id=actor AND l.client_id=t.client_id
        ))
        OR
        -- The designated process login is a scoped collaborator. Do not
        -- mistake a regular staff attachment for a client response.
        (t.client_id=ANY(public.process_client_scope()) AND u.email_confirmed_at IS NOT NULL
          AND EXISTS (SELECT FROM project_mail.subscriptions s
            WHERE s.user_id=actor AND s.company_id=t.client_id AND s.login_email=lower(trim(u.email))))
      )
    FOR SHARE OF t;
  IF NOT FOUND THEN RETURN NEW; END IF;

  INSERT INTO public.notifications (user_id,task_id,type,title,body)
    SELECT juliana,NEW.task_id,'document_attached','Cliente anexou documento',details
    FROM auth.users u JOIN public.profiles p ON p.id=u.id AND p.is_active
    WHERE u.id=juliana AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<=now())
      AND public.has_role(u.id,'admin'::public.app_role) AND NOT public.has_role(u.id,'client'::public.app_role)
    ON CONFLICT (task_id,user_id) WHERE type='document_attached'
    DO UPDATE SET title=excluded.title,body=excluded.body,is_read=false,created_at=now();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.notify_client_document_attachment() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER client_document_attachment_notice AFTER INSERT ON public.attachments
  FOR EACH ROW EXECUTE FUNCTION public.notify_client_document_attachment();

-- Clear only the provisional notice, in the same transaction that submits,
-- closes, hides or reassigns the request. No update to task status or email.
CREATE FUNCTION public.clear_client_attachment_notice()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.notifications WHERE task_id=NEW.id AND type='document_attached';
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.clear_client_attachment_notice() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER clear_client_attachment_notice AFTER UPDATE ON public.tasks
  FOR EACH ROW WHEN (
    OLD.client_id IS DISTINCT FROM NEW.client_id
    OR OLD.client_document_requested_at IS DISTINCT FROM NEW.client_document_requested_at
    OR (OLD.client_document_submitted_at IS NULL AND NEW.client_document_submitted_at IS NOT NULL)
    OR (OLD.client_portal_visible AND NOT NEW.client_portal_visible)
    OR (OLD.client_document_request AND NOT NEW.client_document_request)
    OR (OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL)
    OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
    OR (OLD.status IS DISTINCT FROM NEW.status AND NEW.status::text='done')
    OR (NOT OLD.is_demo AND NEW.is_demo)
  ) EXECUTE FUNCTION public.clear_client_attachment_notice();

COMMIT;

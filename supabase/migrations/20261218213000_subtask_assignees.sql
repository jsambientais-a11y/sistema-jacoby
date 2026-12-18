BEGIN;

-- NULL means the original single-assignee row. No backfill and no historical alerts.
ALTER TABLE public.subtasks ADD COLUMN assignee_ids uuid[];
ALTER TABLE public.notifications ADD COLUMN subtask_id uuid
  REFERENCES public.subtasks(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX subtask_assignment_notice_once ON public.notifications(subtask_id,user_id)
  WHERE type='subtask_assignment' AND subtask_id IS NOT NULL;

-- Same selection for the picker and for writes. Return only internal user IDs,
-- never client logins, addresses, or the list of companies of another person.
CREATE FUNCTION public.eligible_subtask_assignees(_client_id uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id
  FROM public.profiles p
  JOIN auth.users u ON u.id=p.id AND u.deleted_at IS NULL
    AND (u.banned_until IS NULL OR u.banned_until<=now())
  LEFT JOIN public.user_permissions a ON a.user_id=p.id
  WHERE p.is_active AND public.has_app_permission('tasks')
    AND NOT public.has_role(auth.uid(),'client')
    AND EXISTS (SELECT FROM public.profiles me WHERE me.id=auth.uid() AND me.is_active)
    AND (public.process_client_scope() IS NULL OR _client_id=ANY(public.process_client_scope()))
    AND NOT public.has_role(p.id,'client')
    AND NOT EXISTS (SELECT FROM public.client_user_links link WHERE link.user_id=p.id)
    AND (public.has_role(p.id,'admin') OR (
      public.has_role(p.id,'collaborator') AND 'tasks'=ANY(a.permissions)
      AND (a.task_client_ids IS NULL OR _client_id=ANY(a.task_client_ids))
    ))
$$;
REVOKE ALL ON FUNCTION public.eligible_subtask_assignees(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.eligible_subtask_assignees(uuid) TO authenticated;

CREATE FUNCTION public.prepare_subtask_assignees()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  picked uuid[];
  previous uuid[] := '{}';
  company uuid;
BEGIN
  IF TG_OP='UPDATE' THEN
    previous := coalesce(OLD.assignee_ids,array_remove(ARRAY[OLD.assignee_id],NULL));
    IF NEW.task_id IS DISTINCT FROM OLD.task_id THEN
      RAISE EXCEPTION 'Não é possível transferir uma subtarefa para outro processo.';
    END IF;
    IF NEW.assignee_ids IS NOT DISTINCT FROM OLD.assignee_ids THEN
      IF NEW.assignee_id IS NOT DISTINCT FROM OLD.assignee_id THEN RETURN NEW; END IF;
      -- Older clients and ON DELETE SET NULL only update the first person.
      NEW.assignee_ids := array_prepend(NEW.assignee_id,array_remove(previous,OLD.assignee_id));
    END IF;
  END IF;
  SELECT coalesce(array_agg(person ORDER BY first_position),'{}'::uuid[]) INTO picked
  FROM (
    SELECT person,min(position) first_position
    FROM unnest(coalesce(NEW.assignee_ids,ARRAY[NEW.assignee_id])) WITH ORDINALITY ids(person,position)
    WHERE person IS NOT NULL GROUP BY person
  ) ordered;
  -- A cascading deletion may clear the old primary, never add a person.
  IF picked IS DISTINCT FROM previous AND NOT (
    pg_trigger_depth()>1 AND picked <@ previous
    AND NOT EXISTS (SELECT FROM public.profiles p WHERE p.id=previous[1])
  ) THEN
    SELECT client_id INTO company FROM public.tasks WHERE id=NEW.task_id;
    IF NOT FOUND OR NOT public.can_view_task(NEW.task_id) OR NOT public.has_app_permission('tasks')
      OR public.has_role(auth.uid(),'client') THEN
      RAISE EXCEPTION 'Sem acesso para atribuir esta subtarefa.' USING ERRCODE='42501';
    END IF;
    IF EXISTS (
      SELECT FROM unnest(picked) person WHERE NOT person=ANY(previous)
        AND person NOT IN (SELECT public.eligible_subtask_assignees(company))
    ) THEN
      RAISE EXCEPTION 'Um dos responsáveis não tem acesso a este cliente na Gestão de Processos. Revise a seleção.'
        USING ERRCODE='42501';
    END IF;
  END IF;
  NEW.assignee_ids := picked;
  NEW.assignee_id := picked[1];
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.prepare_subtask_assignees() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER prepare_subtask_assignees BEFORE INSERT OR UPDATE OF assignee_id, assignee_ids, task_id
  ON public.subtasks FOR EACH ROW EXECUTE FUNCTION public.prepare_subtask_assignees();

-- Replace either existing trigger (production and local names differ).
DROP TRIGGER IF EXISTS jacoby_notify_subtask_assignment ON public.subtasks;
DROP TRIGGER IF EXISTS trg_notify_subtask_assignment ON public.subtasks;
CREATE FUNCTION public.notify_selected_subtask_assignees()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  previous uuid[] := '{}';
  actor uuid := auth.uid();
  assigner text;
  parent_title text;
BEGIN
  IF TG_OP='UPDATE' THEN
    previous := coalesce(OLD.assignee_ids,array_remove(ARRAY[OLD.assignee_id],NULL));
    IF NEW.assignee_ids IS NOT DISTINCT FROM OLD.assignee_ids
      AND NEW.assignee_id IS NOT DISTINCT FROM OLD.assignee_id THEN RETURN NEW; END IF;
    DELETE FROM public.notifications WHERE subtask_id=NEW.id AND type='subtask_assignment'
      AND NOT user_id=ANY(NEW.assignee_ids);
  END IF;
  IF cardinality(NEW.assignee_ids)=0 THEN RETURN NEW; END IF;
  SELECT coalesce(full_name,email) INTO assigner FROM public.profiles WHERE id=actor;
  SELECT title INTO parent_title FROM public.tasks WHERE id=NEW.task_id;
  INSERT INTO public.notifications(user_id,task_id,subtask_id,type,title,body)
    SELECT person,NEW.task_id,NEW.id,'subtask_assignment','Nova subtarefa atribuída a você',
      coalesce(assigner,'Alguém') || ' atribuiu a subtarefa "' ||
      regexp_replace(coalesce(NEW.title,''),'<[^>]+>','','g') || '" em: ' || coalesce(parent_title,'Tarefa sem título')
    FROM unnest(NEW.assignee_ids) person
    WHERE NOT person=ANY(previous) AND person IS DISTINCT FROM actor
    ON CONFLICT (subtask_id,user_id) WHERE type='subtask_assignment' AND subtask_id IS NOT NULL DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.notify_selected_subtask_assignees() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER notify_selected_subtask_assignees AFTER INSERT OR UPDATE OF assignee_id,assignee_ids
  ON public.subtasks FOR EACH ROW EXECUTE FUNCTION public.notify_selected_subtask_assignees();

-- Apply the existing protection for assigned subtasks to every selected account.
CREATE OR REPLACE FUNCTION public.prevent_assignee_subtask_deletion()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid()=ANY(coalesce(OLD.assignee_ids,ARRAY[OLD.assignee_id]))
     AND NOT public.has_role(auth.uid(),'admin')
     AND EXISTS (SELECT FROM public.tasks t WHERE t.id=OLD.task_id AND t.created_by IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'Apenas o criador da tarefa ou um administrador pode excluir esta subtarefa.'
      USING ERRCODE='42501';
  END IF;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.prevent_assignee_subtask_deletion() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS trg_prevent_assignee_subtask_deletion ON public.subtasks;
CREATE TRIGGER trg_prevent_assignee_subtask_deletion BEFORE DELETE ON public.subtasks
  FOR EACH ROW EXECUTE FUNCTION public.prevent_assignee_subtask_deletion();

-- Keep the company boundary ahead of all participation rules.
CREATE OR REPLACE FUNCTION public.can_view_task(_task_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT FROM public.tasks t CROSS JOIN (SELECT public.process_client_scope() ids) scope
    WHERE t.id=_task_id AND CASE WHEN scope.ids IS NOT NULL
      THEN NOT t.is_demo AND t.client_id=ANY(scope.ids)
      ELSE public.has_role(auth.uid(),'admin') OR t.assignee_id=auth.uid() OR t.created_by=auth.uid()
        OR EXISTS(SELECT FROM public.task_collaborators tc WHERE tc.task_id=t.id AND tc.collaborator_id=auth.uid())
        OR EXISTS(SELECT FROM public.subtasks s WHERE s.task_id=t.id AND (
          s.assignee_id=auth.uid() OR (auth.uid()=ANY(s.assignee_ids)
            AND public.has_app_permission('tasks') AND NOT public.has_role(auth.uid(),'client'))))
      END
  )
$$;
NOTIFY pgrst,'reload schema';
COMMIT;

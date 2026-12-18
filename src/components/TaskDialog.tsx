import { SubtaskDocuments, type StepRequest } from "@/components/SubtaskDocuments";
import { IndividualDocumentRequest, type IndividualRequest } from "@/components/IndividualDocumentRequest";
import { SubtaskAssigneePicker } from "@/components/SubtaskAssigneePicker";
import { newSubtaskAssignment, subtaskAssigneeIds } from "@/lib/subtask-assignees";
import { saveSubtaskAssignees } from "@/lib/save-subtask-assignees";
import {
  createTaskUploadLock,
  uploadTaskAttachment,
  uploadTaskAttachmentBatch,
  MAX_TASK_ATTACHMENT_SIZE,
} from "@/lib/task-attachments";
import { useEffect, useRef, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { insertTaskDraft, missingProjectEmailColumn } from "@/lib/project-email-compat";
import { isStaticPreview, useAuth } from "@/hooks/use-auth";
import { individualProcesses } from "@/lib/process-client-access";
import { useTaskClients, useColumns, useTaskProfiles, type Task } from "@/hooks/use-data";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Trash2, Paperclip, Send, Download, ExternalLink, X, Plus, Link2, ChevronDown, ChevronRight, Clock3, AlignLeft, Pencil } from "lucide-react";
import { format } from "date-fns";
import { AttachmentPreviewDialog } from "@/components/AttachmentPreviewDialog";
import { collaboratorChanges } from "@/lib/task-notifications";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { RichTextEditor, RichTextView } from "@/components/RichTextEditor";
import { SortableSubtaskList, SubtaskDragHandle, SubtaskNotesInline } from "@/components/SortableSubtaskList";

import { SaveProcessTemplate } from "@/components/SaveProcessTemplate";
import { useProcessTemplates } from "@/hooks/use-process-templates";
import { instantiateProcessSteps, type ProcessTemplate } from "@/lib/task-process-templates";

import type { ChatGptTaskDraft } from "@/lib/chatgpt-connection";

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  task?: Task | null;
  focusStepId?: string;
  initialTemplate?: ProcessTemplate | null;
  initialDraft?: ChatGptTaskDraft | null;
  defaultColumnId?: string | null;
}

interface Subtask extends StepRequest { id: string; title: string; done: boolean; position: number; due_date: string | null; assignee_id: string | null; assignee_ids: string[] | null; notes: string | null; }

interface SubtaskDueChange { id: string; subtask_id: string; old_due_date: string | null; new_due_date: string | null; reason: string | null; created_at: string; }
interface Comment { id: string; title: string | null; body: string; author_id: string; created_at: string; }

const DEFAULT_DEADLINE_TIME = "12:00";
const deadlineToIso = (date: string) =>
  date ? new Date(`${date}T${DEFAULT_DEADLINE_TIME}:00`).toISOString() : null;
const normalizeDueTime = (time: string | null) => time?.slice(0, 5) ?? "";
interface Attachment { id: string; file_name: string; storage_path: string; mime_type: string | null; size_bytes: number | null; }
const LINK_MIME = "text/uri-list";

export function TaskDialog({ open, onOpenChange, task, defaultColumnId, initialTemplate, initialDraft, focusStepId }: Props) {
  const qc = useQueryClient();
  const { user, isAdmin, taskClientIds, permissions } = useAuth();
  const individual = individualProcesses(taskClientIds, permissions);
  const { data: cols } = useColumns();
  const { data: clients } = useTaskClients();
  const defaultClient = taskClientIds?.length === 1 ? taskClientIds[0] : "";
  const { data: profiles } = useTaskProfiles();

  const templates = useProcessTemplates();
  const [templateDraft, setTemplateDraft] = useState<ProcessTemplate | null>(null);
  const [templateStepDates, setTemplateStepDates] = useState<string[]>([]);
  // Ids estáveis para arrastar as etapas do modelo (as etapas em si não têm id).
  const [templateStepIds, setTemplateStepIds] = useState<string[]>([]);
  const [templateNotesEditing, setTemplateNotesEditing] = useState<string | null>(null);
  useEffect(() => {
    const count = templateDraft?.steps.length ?? 0;
    if (templateStepIds.length !== count) setTemplateStepIds(Array.from({ length: count }, (_, i) => templateStepIds[i] ?? crypto.randomUUID()));
  }, [templateDraft?.steps.length, templateStepIds]);
  const reorderTemplateSteps = (orderedIds: string[]) => {
    if (!templateDraft) return;
    const order = orderedIds.map((id) => templateStepIds.indexOf(id));
    if (order.some((i) => i < 0)) return;
    setTemplateDraft({ ...templateDraft, steps: order.map((i) => templateDraft.steps[i]) });
    setTemplateStepDates((dates) => order.map((i) => dates[i] || ""));
    setTemplateStepIds(orderedIds);
  };
  const removeTemplateStep = (index: number) => {
    if (!templateDraft) return;
    setTemplateDraft({ ...templateDraft, steps: templateDraft.steps.filter((_, i) => i !== index) });
    setTemplateStepDates((dates) => dates.filter((_, i) => i !== index));
    setTemplateStepIds((ids) => ids.filter((_, i) => i !== index));
  };
  const applyTemplate = (model:ProcessTemplate) => {
    setTemplateDraft({...structuredClone(model),steps:model.steps.map(step=>({...step,assigneeId:null,assigneeIds:[],offsetDays:null}))});
    setTemplateStepDates(model.steps.map(()=>""));
    setTitle(model.title);setDescription("");
    setPriority(model.priority as Task["priority"]);setStatus("todo");
    setColumnId(defaultColumnId || cols?.[0]?.id || "");
    setClientId(defaultClient);setDueDate("");setDueTime("");setCollaboratorIds([]);
    setAssigneeId(user?.id || "");
    setNewSubtask(""); setNewSubtaskNotes(""); setNewStepRequest(null); setNewSubtaskDue("");
    setNewSubtaskAssignees([]);
    setClientPortalVisible(false);setClientDocumentRequest(false);setRecurrenceEnabled(false);
  };
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<Task["status"]>("todo");
  const [priority, setPriority] = useState<Task["priority"]>("medium");
  const [columnId, setColumnId] = useState<string>("");
  const [clientId, setClientId] = useState<string>("");
  const clientName = clients?.find((c) => c.id === clientId)?.name;
  const [savedClientId, setSavedClientId] = useState("");
  const [assigneeId, setAssigneeId] = useState<string>("");
  const [collaboratorIds, setCollaboratorIds] = useState<string[]>([]);
  const [collaboratorPickerOpen, setCollaboratorPickerOpen] = useState(false);
  const [dueDate, setDueDate] = useState<string>("");
  const [dueTime, setDueTime] = useState<string>("");
  const [clientPortalVisible, setClientPortalVisible] = useState(false);
  const [clientDocumentRequest, setClientDocumentRequest] = useState(false);
  const [currentTaskId, setCurrentTaskId] = useState<string | null>(null);
  const clientChanged = !!currentTaskId && savedClientId !== clientId;
  const currentTaskIdRef = useRef<string | null>(null);
  const legacyDraftIdRef = useRef<string | null>(null);


  const [subtasks, setSubtasks] = useState<Subtask[]>([]);
  const [fileStepId, setFileStepId] = useState<string | null>(null);
  const fileStep = subtasks.find((step) => step.id === fileStepId);
  const openRequests = subtasks.filter((s) => !!s.document_request && !s.done);
  const chooseDestination = !fileStep && (!!fileStepId || (individual && fileStepId == null && openRequests.length > 0));
  const [newSubtask, setNewSubtask] = useState("");
  const [newStepRequest, setNewStepRequest] = useState<string | null>(null);
  const [newSubtaskNotes, setNewSubtaskNotes] = useState("");
  const [newSubtaskDue, setNewSubtaskDue] = useState("");
  const [newSubtaskAssignees, setNewSubtaskAssignees] = useState<string[]>([]);

  const [subDueChanges, setSubDueChanges] = useState<Record<string, SubtaskDueChange[]>>({});
  const [subDueOpen, setSubDueOpen] = useState<Record<string, boolean>>({});

  const [editingSubtaskId, setEditingSubtaskId] = useState<string | null>(null);
  const [subtaskTitleDraft, setSubtaskTitleDraft] = useState("");
  const subtaskTitleCancelled = useRef(false);
  const [notesEditingId, setNotesEditingId] = useState<string | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [newComment, setNewComment] = useState("");
  const [newCommentTitle, setNewCommentTitle] = useState("");
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [saving, setSaving] = useState(false);
  const [attachmentUploading, setAttachmentUploading] = useState(false);
  const attachmentUploadLock = useRef(createTaskUploadLock());
  const [previewAttachment, setPreviewAttachment] = useState<Attachment | null>(null);
  const canDeleteTask = !!currentTaskId && (!!isAdmin || !task || task.created_by === user?.id);
  const canDeleteSubtask = (subtask: Subtask) =>
    !!isAdmin || !subtaskAssigneeIds(subtask).includes(user?.id ?? "") || task?.created_by === user?.id;

  // Recurrence (only used on create)
  const [recurrenceEnabled, setRecurrenceEnabled] = useState(false);
  const [recurrenceDays, setRecurrenceDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [recurrenceEnd, setRecurrenceEnd] = useState<string>("");
  const [recurrenceOffsets, setRecurrenceOffsets] = useState<Record<number, number>>({
    0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0,
  });

  useEffect(() => {
    if (!open) return;
    setTemplateDraft(null);
    setSavedClientId(task?.client_id ?? "");
    if (task) {
      setSubtasks([]); setComments([]); setAttachments([]); setCollaboratorIds([]);
      setFileStepId(null);
      setTitle(task.title);
      setDescription(task.description ?? "");
      setStatus(task.status);
      setPriority(task.priority);
      setColumnId(task.column_id ?? "");
      setClientId(task.client_id ?? "");
      setAssigneeId(task.assignee_id ?? "");
      void loadCollaborators(task.id);
      setDueDate(task.due_date ? format(new Date(task.due_date), "yyyy-MM-dd") : "");
      setDueTime(normalizeDueTime(task.due_time));
      setClientPortalVisible(!!task.client_portal_visible);
      setClientDocumentRequest(!!task.client_document_request);
      currentTaskIdRef.current = task.id;
      setCurrentTaskId(task.id);
      setNewSubtask(""); setNewSubtaskNotes(""); setNewStepRequest(null);
      setNewSubtaskDue("");
      setNewSubtaskAssignees([]);
      loadRelated(task.id);
    } else {
      setTitle(""); setDescription(""); setStatus("todo"); setPriority("medium");
      setColumnId(defaultColumnId ?? ""); setClientId(defaultClient); setAssigneeId(user?.id || ""); setCollaboratorIds([]); setDueDate(""); setDueTime(""); setClientPortalVisible(false); setClientDocumentRequest(false);
      currentTaskIdRef.current = null;
      setCurrentTaskId(null);
      setFileStepId(null);
      setSubtasks([]); setComments([]); setAttachments([]); setNewCommentTitle(""); setNewComment(""); setOpenComments({});
      setNewSubtask(""); setNewSubtaskNotes(""); setNewStepRequest(null);
      setNewSubtaskDue("");
      setNewSubtaskAssignees([]);
      setRecurrenceEnabled(false);
      setRecurrenceDays([1, 2, 3, 4, 5]);
      setRecurrenceEnd("");
      setRecurrenceOffsets({ 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 });
    }
    if (!task && initialTemplate) applyTemplate(initialTemplate);
    if (!task && !initialTemplate && initialDraft) {
      setTitle(initialDraft.title);
      setClientId(initialDraft.clientId ?? defaultClient);
      setDueDate(initialDraft.dueDate ?? "");
      setPriority(initialDraft.priority);
    }

  }, [open, task, defaultColumnId, initialTemplate, initialDraft, defaultClient]);

  // A reassignment can revoke the row itself, so realtime may not deliver
  // an event. Refresh access and requests without overwriting unsaved text.
  useEffect(() => {
    if (!open || !individual || !currentTaskId) return;
    let cancelled = false;
    let checking = false;
    const checkAccess = async () => {
      if (checking || document.hidden) return;
      checking = true;
      try {
        const { data, error } = await supabase.from("tasks")
          .select("id,subtasks(id,document_request,document_request_id)")
          .eq("id", currentTaskId).maybeSingle();
        if (cancelled || error || currentTaskIdRef.current !== currentTaskId) return;
        if (!data) {
          setSubtasks([]);
          onOpenChange(false);
          return;
        }
        const steps: Array<StepRequest & { id: string }> = data.subtasks ?? [];
        const visible = new Map(steps.map((step) => [step.id, step]));
        setSubtasks((rows) => rows.filter((s) => visible.has(s.id))
          .map((s) => ({ ...s, ...visible.get(s.id) })));
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(checkAccess, 30000);
    window.addEventListener("focus", checkAccess);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", checkAccess);
    };
  }, [open, individual, currentTaskId, onOpenChange]);

  const loadRelated = async (taskId: string) => {
    const [s, c, a] = await Promise.all([
      supabase.from("subtasks").select("*").eq("task_id", taskId).order("position"),
      supabase.from("comments").select("*").eq("task_id", taskId).order("created_at"),
      supabase.from("attachments").select("*").eq("task_id", taskId).order("created_at"),
    ]);
    if (taskId !== currentTaskIdRef.current) return;
    setSubtasks((s.data ?? []) as Subtask[]);
    setComments((c.data ?? []) as Comment[]);
    setAttachments((a.data ?? []) as Attachment[]);
  };

  const loadCollaborators = async (taskId: string) => {
    const { data, error } = await (supabase.from("task_collaborators") as any)
      .select("collaborator_id")
      .eq("task_id", taskId);
    if (error) {
      toast.error(error.message);
      return;
    }
    if (taskId !== currentTaskIdRef.current) return;
    setCollaboratorIds((data ?? []).map((collaborator: { collaborator_id: string }) => collaborator.collaborator_id));
  };

  const syncCollaborators = async (taskId: string) => {
    if (individual) return;
    const { data: saved, error: loadError } = await (supabase.from("task_collaborators") as any)
      .select("collaborator_id")
      .eq("task_id", taskId);
    if (loadError) throw loadError;
    const { toAdd, toRemove } = collaboratorChanges(
      (saved ?? []).map((row: { collaborator_id: string }) => row.collaborator_id),
      collaboratorIds,
    );
    if (toRemove.length > 0) {
      const { error: deleteError } = await (supabase.from("task_collaborators") as any)
        .delete()
        .eq("task_id", taskId)
        .in("collaborator_id", toRemove);
      if (deleteError) throw deleteError;
    }
    if (toAdd.length === 0) return;
    const { error: insertError } = await (supabase.from("task_collaborators") as any).insert(
      toAdd.map((collaboratorId) => ({
        task_id: taskId,
        collaborator_id: collaboratorId,
        added_by: user?.id ?? null,
      })),
    );
    if (insertError) throw insertError;
  };

  const toggleCollaborator = (collaboratorId: string) => {
    setCollaboratorIds((current) =>
      current.includes(collaboratorId)
        ? current.filter((id) => id !== collaboratorId)
        : [...current, collaboratorId],
    );
  };

  const buildPayload = () => ({
    title: title.trim() || "Sem título",
    description: description || null,
    status,
    priority,
    // The clean board starts with standard columns. If the dialog was opened
    // from the global “Nova tarefa” action, put the task in the first column
    // instead of creating a task that has no Kanban location.
    column_id: columnId || cols?.[0]?.id || null,
    client_id: clientId || null,
    assignee_id: assigneeId || null,
    due_date: deadlineToIso(dueDate),
    due_time: dueDate ? dueTime || null : null,
    completed_at: status === "done" ? new Date().toISOString() : null,
    ...(!individual ? {
      client_portal_visible: Boolean(clientId && clientPortalVisible && clientDocumentRequest),
      client_document_request: Boolean(clientId && clientDocumentRequest),
    } : {}),
  });

  // React can retain the previous user while Supabase refreshes or clears an
  // expired token. Database writes must use the live session so they are sent
  // as `authenticated`, not `anon` (which RLS correctly rejects).
  const getAuthenticatedUser = async () => {
    if (isStaticPreview) {
      if (!user) {
        toast.error("Entre com sua conta local para criar uma tarefa.");
        return null;
      }
      return { user, client: supabase };
    }
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user) {
      toast.error("Sua sessão expirou. Entre novamente para criar uma tarefa.");
      return null;
    }
    const { data: { user: authenticatedUser }, error } = await supabase.auth.getUser();
    if (error || !authenticatedUser) {
      toast.error("Não foi possível validar sua sessão. Entre novamente para criar uma tarefa.");
      return null;
    }
    const url = import.meta.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
    const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
    if (!url || !publishableKey) {
      toast.error("A conexão com o Supabase não está configurada.");
      return null;
    }

    // Use the verified access token explicitly for task creation. This avoids a
    // stale internal auth state causing PostgREST to receive the request as anon.
    const authenticatedClient = createClient<Database>(url, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${session.access_token}` } },
    });
    return { user: authenticatedUser, client: authenticatedClient };
  };

  const insertDraft = async (
    client: typeof supabase,
    row: ReturnType<typeof buildPayload> & { id: string; created_by: string },
  ) => {
    const result = await insertTaskDraft(row, (data) => client.from("tasks").insert(data));
    if (result.legacySchema && !result.error) legacyDraftIdRef.current = row.id;
    return result;
  };

  // Ensures a task row exists so sub-features (subtasks/comments/files) can attach.
  // Auto-creates a draft when the dialog is in "new task" mode.
  const validProcessClient = () => {
    if (!taskClientIds || (clientId && clients?.some((client) => client.id === clientId))) return true;
    toast.error("Selecione um cliente autorizado para este processo.");
    return false;
  };
  const ensureTask = async (): Promise<string | null> => {
    const existingId = currentTaskIdRef.current ?? currentTaskId;
    if (existingId) return existingId;
    if (!validProcessClient()) return null;
    if (templateDraft) { toast.message("Salve o novo processo para começar a atualizar as etapas e anexos."); return null; }
    const authenticated = await getAuthenticatedUser();
    if (!authenticated) return null;
    if (!title.trim()) { toast.error("Defina um título antes de adicionar itens"); return null; }
    if (!dueDate && !recurrenceEnabled) { toast.error("Defina um prazo antes de criar a tarefa"); return null; }
    // Do not use INSERT ... RETURNING here. The tasks SELECT policy checks
    // visibility through can_view_task(), which cannot see a just-inserted row
    // from inside the same RETURNING statement. A client UUID lets us continue
    // with the new task without that second RLS evaluation.
    const taskId = crypto.randomUUID();
    const { error } = await insertDraft(authenticated.client, {
      id: taskId,
      ...buildPayload(),
      // Adding a file/subtask creates an internal draft; only explicit Save publishes a request.
      client_portal_visible: false,
      client_document_request: false,
      created_by: authenticated.user.id,
    });
    if (error) { toast.error(error.message); return null; }
    currentTaskIdRef.current = taskId;
    setSavedClientId(clientId);
    setCurrentTaskId(taskId);
    await syncCollaborators(taskId);
    await supabase.from("task_history").insert({ task_id: taskId, user_id: authenticated.user.id, action: "created" });
    qc.invalidateQueries({ queryKey: ["tasks"] });
    return taskId;
  };

  const createIndividualRequest = async (request: IndividualRequest) => {
    if (!clientId || individual || !validProcessClient()) return false;
    const parentId = await ensureTask();
    if (!parentId) return false;
    const { data, error } = await supabase.from("subtasks").insert({
      task_id: parentId,
      position: subtasks.length,
      title: request.title,
      due_date: deadlineToIso(request.due),
      document_request: request.instructions,
      document_individual: true,
      ...newSubtaskAssignment([request.recipient]),
    }).select("*").single();
    if (error || !data || currentTaskIdRef.current !== parentId) throw new Error("Falha no pedido individual");
    setSubtasks((current) => [...current, data as Subtask]);
    setFileStepId(data.id);
    void qc.invalidateQueries({queryKey: ["subtasks"]});
    toast.success(!task || task.project_email_ready === false
      ? "Pedido no rascunho. Salve a tarefa para concluir."
      : "Pedido salvo em uma subtarefa individual.");
    return true;
  };

  const commitPendingSubtask = async (taskId: string): Promise<boolean> => {
    const title = newSubtask.trim();
    if (!title) return true;

    const due = newSubtaskDue;
    const position = subtasks.length;
    const { data, error } = await supabase.from("subtasks").insert({
      task_id: taskId,
      title,
      notes: newSubtaskNotes.trim() || null,
      ...(newStepRequest?.trim() && !individual ? { document_request: newStepRequest.trim() } : {}),
      position,
      due_date: deadlineToIso(due),
      ...newSubtaskAssignment(individual && user ? [user.id] : newSubtaskAssignees),
    }).select("*").single();

    if (error) {
      toast.error(error.message);
      return false;
    }

    setSubtasks((prev) => [...prev, data as Subtask]);
    setNewSubtask(""); setNewSubtaskNotes(""); setNewStepRequest(null);
    setNewSubtaskDue("");
    setNewSubtaskAssignees([]);
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["tasks"] }),
      qc.invalidateQueries({ queryKey: ["subtasks"] }),
    ]);
    return true;
  };

  function validStepRequest() {
    if (newStepRequest === null || individual) return true;
    if (newStepRequest.trim() && newSubtask.trim() && newSubtaskAssignees.length) return true;
    toast.error("Informe o título, os documentos e pelo menos um responsável da subtarefa.");
    return false;
  }

  const save = async () => {
    if (!validStepRequest()) return;
    if (!validProcessClient()) return;
    if (!title.trim()) { toast.error("Título é obrigatório"); return; }
    const authenticated = await getAuthenticatedUser();
    if (!authenticated) return;
    const existingTaskId = currentTaskIdRef.current ?? currentTaskId;
    if (templateDraft && !clientId) { toast.error("Selecione o cliente do novo processo."); return; }
    if (!existingTaskId && !recurrenceEnabled && !dueDate) {
      toast.error("Prazo é obrigatório para criar uma tarefa");
      return;
    }
    setSaving(true);
    try {
      const payload = buildPayload();
      if (existingTaskId) {
        const { error } = await supabase.from("tasks").update(payload).eq("id", existingTaskId);
        if (error) throw error;
        setSavedClientId(clientId);
        await syncCollaborators(existingTaskId);
        await supabase.from("task_history").insert({ task_id: existingTaskId, user_id: authenticated.user.id, action: "updated" });
        if (!(await commitPendingSubtask(existingTaskId))) return;
      } else if (templateDraft) {
        const taskId=crypto.randomUUID();
        const rows = instantiateProcessSteps(templateDraft, taskId, dueDate, true, () => crypto.randomUUID())
          .map((row, index) => ({
            ...row,
            ...newSubtaskAssignment(individual && user ? [user.id] : templateDraft.steps[index].assigneeIds),
            due_date: deadlineToIso(templateStepDates[index] || ""),
          }));
        if (newSubtask.trim()) rows.push({
          id: crypto.randomUUID(), task_id: taskId, title: newSubtask.trim(), notes: newSubtaskNotes.trim() || null,
          done: false, position: rows.length, due_date: deadlineToIso(newSubtaskDue),
          ...newSubtaskAssignment(individual && user ? [user.id] : newSubtaskAssignees),
        });
        const created = await insertDraft(authenticated.client, {
          id: taskId,
          ...payload,
          status: "todo",
          completed_at: null,
          created_by: authenticated.user.id,
        });
        if(created.error)throw created.error;
        try {
          if(rows.length) {
            const inserted=await authenticated.client.from("subtasks").insert(rows);
            if(inserted.error)throw inserted.error;
          }
          await syncCollaborators(taskId);
        } catch(error) {
          const rollback=await authenticated.client.from("tasks").delete().eq("id",taskId).eq("created_by",authenticated.user.id).select("id");
          if(rollback.error || !rollback.data?.some((row: { id: string })=>row.id===taskId)) {
            setSavedClientId(clientId);
            currentTaskIdRef.current=taskId;setCurrentTaskId(taskId);
            throw new Error("O processo foi criado, mas algumas etapas falharam. Não crie novamente: confira a tarefa já criada.");
          }
          throw error;
        }
        currentTaskIdRef.current=taskId;setCurrentTaskId(taskId);
        await authenticated.client.from("task_history").insert({task_id:taskId,user_id:authenticated.user.id,action:"created"});
      } else if (recurrenceEnabled) {
        if (newSubtask.trim()) {
          toast.error("Para subtarefas com responsável, crie uma tarefa única ou adicione após criar as recorrências.");
          return;
        }
        if (recurrenceDays.length === 0) { toast.error("Selecione ao menos um dia da semana"); setSaving(false); return; }
        if (!recurrenceEnd) { toast.error("Defina a data final da recorrência"); setSaving(false); return; }
                const start = new Date(); start.setHours(0, 0, 0, 0);
        const end = new Date(recurrenceEnd + "T23:59:59");
        if (end < start) { toast.error("A data final deve ser futura"); setSaving(false); return; }
        const rows: ReturnType<typeof buildPayload>[] = [];
        for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
          const wd = d.getDay();
          if (!recurrenceDays.includes(wd)) continue;
          const due = new Date(d);
          due.setDate(due.getDate() + (recurrenceOffsets[wd] ?? 0));
          due.setHours(12, 0, 0, 0);
          rows.push({ ...payload, due_date: due.toISOString() });
        }
        if (rows.length === 0) { toast.error("Nenhuma ocorrência no intervalo"); setSaving(false); return; }
        const tasksToCreate = rows.map((row) => ({
          id: crypto.randomUUID(),
          ...row,
          created_by: authenticated.user.id,
        }));
        const { error } = await authenticated.client.from("tasks").insert(tasksToCreate);
        if (error) throw error;
        await Promise.all(tasksToCreate.map((createdTask) => syncCollaborators(createdTask.id)));
        toast.success(`${rows.length} tarefas recorrentes criadas`);
        qc.invalidateQueries({ queryKey: ["tasks"] });
        onOpenChange(false);
        return;
      } else {
        const taskId = crypto.randomUUID();
        const { error } = await insertDraft(authenticated.client, {
          id: taskId,
          ...payload,
          created_by: authenticated.user.id,
        });
        if (error) throw error;
        await supabase.from("task_history").insert({ task_id: taskId, user_id: authenticated.user.id, action: "created" });
        currentTaskIdRef.current = taskId;
        setSavedClientId(clientId);
        setCurrentTaskId(taskId);
        await syncCollaborators(taskId);
        if (!(await commitPendingSubtask(taskId))) return;
      }
      // An attachment can create a draft before Save. A template can still roll back
      // after its INSERT. Release the email only after the complete save succeeds.
      const savedId = currentTaskIdRef.current;
      let noticeFailed = false;
      let missingEmailSchema = Boolean(savedId && legacyDraftIdRef.current === savedId);
      if (savedId && !missingEmailSchema && (!task || task.project_email_ready === false) && !isStaticPreview) {
        const result = await authenticated.client
          .from("tasks")
          .update({ project_email_ready: true })
          .eq("id", savedId)
          .eq("project_email_ready", false)
          .select("id")
          .maybeSingle();
        missingEmailSchema = missingProjectEmailColumn(result.error);
        noticeFailed = Boolean(result.error || !result.data);
      }
      if (missingEmailSchema) {
        toast.success("Tarefa salva. Os avisos por e-mail ainda não estão disponíveis neste banco.");
      } else if (noticeFailed) {
        toast.warning("Tarefa salva. Não foi possível programar o aviso por e-mail. Abra a tarefa e salve novamente.");
      } else toast.success(templateDraft && !task ? "Novo processo criado a partir do modelo." : currentTaskId || task ? "Tarefa atualizada" : "Tarefa criada");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["tasks"] }),
        qc.invalidateQueries({ queryKey: ["subtasks"] }),
        qc.invalidateQueries({ queryKey: ["task_collaborators"] }),
      ]);
      onOpenChange(false);
    } catch (e) {
      toast.error((e as Error).message);

    } finally { setSaving(false); }
  };

  const remove = async () => {
    if (!currentTaskId) return;
    if (!confirm("Mover esta tarefa para a lixeira? Você pode restaurá-la depois.")) return;
    const { error } = await supabase
      .from("tasks")
      .update({ deleted_at: new Date().toISOString() })
      .eq("id", currentTaskId);
    if (error) return toast.error(error.message);
    toast.success("Tarefa movida para a lixeira");
    qc.invalidateQueries({ queryKey: ["tasks"] });
    onOpenChange(false);
  };


  // Subtasks
  const addSubtask = async () => {
    if (!newSubtask.trim() || !validStepRequest()) return;
    if (clientChanged) {
      toast.message("Salve o cartão para confirmar a mudança de cliente e incluir a nova subtarefa.");
      return;
    }
    if (!(currentTaskIdRef.current ?? currentTaskId) && templateDraft) {
      // Novo processo a partir de modelo: a etapa entra no roteiro e só é gravada ao salvar.
      setTemplateDraft({ ...templateDraft, steps: [...templateDraft.steps, { title: newSubtask.trim(), notes: newSubtaskNotes.trim() || null, assigneeId: newSubtaskAssignees[0] ?? null, assigneeIds: newSubtaskAssignees, offsetDays: null }] });
      setTemplateStepDates((dates) => [...templateDraft.steps.map((_, i) => dates[i] || ""), newSubtaskDue]);
      setNewSubtask(""); setNewSubtaskNotes(""); setNewStepRequest(null); setNewSubtaskDue(""); setNewSubtaskAssignees([]);
      return;
    }
    const tid = await ensureTask();
    if (!tid) return;
    await commitPendingSubtask(tid);
  };


  const toggleSubtask = async (st: Subtask) => {
    await supabase.from("subtasks").update({ done: !st.done }).eq("id", st.id);
    setSubtasks(subtasks.map(s => s.id === st.id ? { ...s, done: !s.done } : s));
  };
  const deleteSubtask = async (id: string) => {
    await supabase.from("subtasks").delete().eq("id", id);
    setSubtasks(subtasks.filter(s => s.id !== id));
  };
  const updateSubtaskDue = async (st: Subtask, isoOrEmpty: string, reason?: string) => {
    const next = deadlineToIso(isoOrEmpty);
    const prev = st.due_date;
    if (next === prev) return;
    const { error } = await supabase.from("subtasks").update({ due_date: next }).eq("id", st.id);
    if (error) return toast.error(error.message);
    setSubtasks(subtasks.map(s => s.id === st.id ? { ...s, due_date: next } : s));
    if (user) {
      await supabase.from("subtask_due_date_changes").insert({
        subtask_id: st.id, old_due_date: prev, new_due_date: next,
        reason: reason?.trim() || null, user_id: user.id,
      });
      // refresh history if open
      if (subDueOpen[st.id]) void loadSubDueChanges(st.id);
    }
  };
  const loadSubDueChanges = async (subtaskId: string) => {
    const { data } = await supabase.from("subtask_due_date_changes")
      .select("*").eq("subtask_id", subtaskId).order("created_at", { ascending: false });
    setSubDueChanges(prev => ({ ...prev, [subtaskId]: (data ?? []) as SubtaskDueChange[] }));
  };
  const toggleSubDueHistory = async (subtaskId: string) => {
    const willOpen = !subDueOpen[subtaskId];
    setSubDueOpen(prev => ({ ...prev, [subtaskId]: willOpen }));
    if (willOpen && !subDueChanges[subtaskId]) await loadSubDueChanges(subtaskId);
  };
  const updateSubtaskAssignees = async (step: Subtask, ids: string[]) => {
    const saved = await saveSubtaskAssignees(step, ids);
    setSubtasks((current) => current.map((item) => item.id === step.id ? { ...item, ...saved } : item));
    void qc.invalidateQueries({ queryKey: ["subtasks"] });
    void qc.invalidateQueries({ queryKey: ["tasks"] });
  };

  const updateSubtaskNotes = async (st: Subtask, notes: string) => {
    const next = notes.trim() || null;
    if (next === (st.notes ?? null)) return;
    const { error } = await (supabase.from("subtasks") as any).update({ notes: next }).eq("id", st.id);
    if (error) return toast.error(error.message);
    setSubtasks(prev => prev.map(s => s.id === st.id ? { ...s, notes: next } : s));
  };
  const startEditSubtaskTitle = (st: Subtask) => {
    subtaskTitleCancelled.current = false;
    setSubtaskTitleDraft(st.title);
    setEditingSubtaskId(st.id);
  };
  const saveSubtaskTitle = async () => {
    const id = editingSubtaskId;
    if (!id || subtaskTitleCancelled.current) return;
    setEditingSubtaskId(null);
    const next = subtaskTitleDraft.trim();
    const current = subtasks.find(s => s.id === id);
    if (!next || !current || next === current.title) return;
    setSubtasks(prev => prev.map(s => s.id === id ? { ...s, title: next } : s));
    const { error } = await supabase.from("subtasks").update({ title: next }).eq("id", id);
    if (error) {
      toast.error(error.message);
      setSubtasks(prev => prev.map(s => s.id === id ? { ...s, title: current.title } : s));
      return;
    }
    void qc.invalidateQueries({ queryKey: ["subtasks"] });
  };
  // Recebe a lista na nova ordem (após arrastar) e grava só as posições que mudaram.
  const reorderSubtasks = async (ordered: Subtask[]) => {
    const changed = ordered.map((s, position) => ({ id: s.id, position, before: s.position })).filter(s => s.position !== s.before);
    setSubtasks(ordered.map((s, position) => ({ ...s, position })));
    if (!changed.length) return;
    const results = await Promise.all(changed.map(s => supabase.from("subtasks").update({ position: s.position }).eq("id", s.id)));
    const failed = results.find(r => r.error)?.error;
    if (failed) toast.error(`Não foi possível salvar a nova ordem: ${failed.message}`);
    void qc.invalidateQueries({ queryKey: ["subtasks"] });
  };

  // Comments
  const addComment = async () => {
    if (!newComment.trim() || !user) return;
    const tid = await ensureTask();
    if (!tid) return;
    const { data, error } = await supabase.from("comments").insert({
      task_id: tid, author_id: user.id, body: newComment, title: newCommentTitle.trim() || null,
    }).select().single();
    if (error) return toast.error(error.message);
    setComments([...comments, data as Comment]);
    setNewComment("");
    setNewCommentTitle("");
  };

  const deleteComment = async (id: string) => {
    const { error } = await supabase.from("comments").delete().eq("id", id);
    if (error) return toast.error(error.message);
    setComments(comments.filter(c => c.id !== id));
  };

  // Attachments
  const uploadFiles = async (files: File[]) => {
    if (!files.length) return;
    try {
      await attachmentUploadLock.current(async () => {
        setAttachmentUploading(true);
        try {
          if (!files.some((file) => file.size > 0 && file.size <= MAX_TASK_ATTACHMENT_SIZE)) {
            await uploadTaskAttachmentBatch(files, async () => {}, toast.error);
            return;
          }
          const authenticated = await getAuthenticatedUser();
          if (!authenticated) return;
          const tid = await ensureTask();
          if (!tid) return;
          const uploaded = await uploadTaskAttachmentBatch(files, async (file) => {
            const attachment = await uploadTaskAttachment({
              client: authenticated.client,
              file,
              taskId: tid,
              userId: authenticated.user.id,
            });
            if (currentTaskIdRef.current !== tid) return;
            setAttachments((prev) => [...prev, attachment as Attachment]);
          }, toast.error);
          if (uploaded) toast.success(uploaded === 1 ? "Arquivo enviado." : `${uploaded} arquivos enviados.`);
        } finally {
          setAttachmentUploading(false);
        }
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível anexar os arquivos.");
    }
  };

  const openAttachment = async (att: Attachment) => {
    if (att.mime_type === LINK_MIME) {
      window.open(att.storage_path, "_blank", "noopener,noreferrer");
      return;
    }

    setPreviewAttachment(att);
  };
  const downloadAttachment = async (att: Attachment) => {
    if (att.mime_type === LINK_MIME) return openAttachment(att);
    const { data, error } = await supabase.storage.from("task-attachments").download(att.storage_path);
    if (error) return toast.error(error.message);

    const blobUrl = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = att.file_name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 30_000);
  };
  const deleteAttachment = async (att: Attachment) => {
    await supabase.storage.from("task-attachments").remove([att.storage_path]);
    await supabase.from("attachments").delete().eq("id", att.id);
    setAttachments(attachments.filter(a => a.id !== att.id));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90vh] max-w-3xl grid-cols-1 overflow-y-auto p-3 sm:p-6"
        // Esc durante a edição inline de uma subtarefa só cancela a edição, não fecha o modal.
        onEscapeKeyDown={(event) => { if (editingSubtaskId || notesEditingId || templateNotesEditing) event.preventDefault(); }}
      >
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-3 pr-6"><DialogTitle>{task ? "Editar tarefa" : templateDraft ? "Novo processo a partir de modelo" : "Nova tarefa"}</DialogTitle>
            {task && <SaveProcessTemplate taskId={task.id} title={task.title} disabled={saving}/>}</div>
        </DialogHeader>

        <div className="space-y-4">
          {!task && !currentTaskId && <section className="space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-4">
            <Label>Usar um modelo de processo</Label>
            <Select value={templateDraft?.id || "__blank__"} onValueChange={id=>{
              const model=templates.data?.find(item=>item.id===id);
              if(model) applyTemplate(model);
              else {setTemplateDraft(null);setTitle("");setDescription("");setAssigneeId(user?.id || "");}
            }}><SelectTrigger><SelectValue/></SelectTrigger><SelectContent><SelectItem value="__blank__">Criar sem modelo</SelectItem>{templates.data?.map(model=><SelectItem key={model.id} value={model.id}>{model.name} · {model.steps.length} etapas</SelectItem>)}</SelectContent></Select>
            {templates.error && <p className="text-xs text-destructive">{templates.error.message}</p>}
            {templateDraft ? <>
              <p className="text-xs text-muted-foreground">Escolha um novo cliente e prazo. Todas as etapas começam pendentes e a descrição começa vazia. As tarefas criadas seguem o fluxo normal do sistema.</p>
              <p className="text-xs text-muted-foreground">O responsável inicial do card é você. Defina os prazos e os responsáveis das subtarefas; os do modelo anterior não são copiados.</p>
              <p className="text-xs text-muted-foreground">As etapas foram preenchidas na aba Subtarefas abaixo.</p>
            </> : <p className="text-xs text-muted-foreground">Para salvar um padrão, abra uma tarefa existente e escolha Salvar como modelo.</p>}
          </section>}
          <div className="space-y-2">
            <Label>Título *</Label>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="O que precisa ser feito?" />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
            <div className="space-y-2">
              <Label className="text-xs">Prioridade</Label>
              <Select value={priority ?? "none"} onValueChange={(v) => setPriority(v === "none" ? null : (v as Task["priority"]))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Sem prioridade</SelectItem>
                  <SelectItem value="low">Baixa</SelectItem>
                  <SelectItem value="medium">Média</SelectItem>
                  <SelectItem value="high">Alta</SelectItem>
                  <SelectItem value="urgent">Urgente</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs">
                Prazo {!task ? <span className="text-destructive">*</span> : null}
              </Label>
              <div className="rounded-md border bg-muted/30 p-1.5 shadow-sm">
                <div className="flex items-center gap-1.5">
                  <Input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="task-deadline-date h-9 flex-1 border-0 bg-transparent px-2 shadow-none focus-visible:ring-0"
                    required={!task && !recurrenceEnabled}
                  />
                  {dueDate && (
                    <Button type="button" size="icon" variant="ghost" className="h-8 w-8 shrink-0" onClick={() => { setDueDate(""); setDueTime(""); }} title="Sem prazo">
                      <X className="h-4 w-4" />
                    </Button>
                  )}
                </div>
                <div className="mt-1 flex items-center gap-2 border-t px-1.5 pt-1.5">
                  <Clock3 className="h-3.5 w-3.5 text-primary" />
                  <Input
                    type="time"
                    value={dueTime}
                    onChange={(e) => setDueTime(e.target.value)}
                    className="h-7 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
                    step="300"
                    disabled={!dueDate}
                    aria-label="Hora do prazo (opcional)"
                  />
                  <span className="whitespace-nowrap text-[10px] text-muted-foreground">Opcional</span>
                </div>
              </div>
            </div>
            <div className="space-y-2">
              <Label className="text-xs">Colaboradores</Label>
              <Popover open={!individual && collaboratorPickerOpen} onOpenChange={setCollaboratorPickerOpen}>
                <PopoverTrigger asChild>
                  <Button disabled={individual} variant="outline" className="w-full justify-between font-normal">
                    <span className="truncate">
                      {collaboratorIds.length === 0
                        ? "Selecionar nomes"
                        : `${collaboratorIds.length} selecionado${collaboratorIds.length === 1 ? "" : "s"}`}
                    </span>
                    <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-64 p-2">
                  <div className="max-h-56 space-y-0.5 overflow-y-auto">
                    {(profiles ?? []).filter((profile) => profile.is_active !== false).map((profile) => {
                      const selected = collaboratorIds.includes(profile.id);
                      const name = profile.full_name || profile.email || "Usuário sem nome";
                      return (
                        <label
                          key={profile.id}
                          className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted"
                        >
                          <Checkbox
                            checked={selected}
                            onCheckedChange={() => toggleCollaborator(profile.id)}
                          />
                          <span className="truncate">{name}</span>
                        </label>
                      );
                    })}
                  </div>
                </PopoverContent>
              </Popover>
            </div>

          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="space-y-2">
              <Label className="text-xs">Status</Label>
              <Select value={columnId || "none"} onValueChange={(v) => setColumnId(v === "none" ? "" : v)}>
                <SelectTrigger><SelectValue placeholder="Nenhuma" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Nenhuma</SelectItem>
                  {cols?.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs">Cliente{templateDraft || taskClientIds ? " *" : ""}</Label>
              <Select
                value={clientId || (taskClientIds ? "" : "none")}
                onValueChange={(v) => {
                  const next = v === "none" ? "" : v;
                  if (next !== clientId) {
                    const assignedDraft = templateDraft?.steps.some((s) => s.assigneeIds?.length);
                    if (newSubtaskAssignees.length || assignedDraft) {
                      if (!window.confirm("Trocar de cliente e limpar os responsáveis das subtarefas ainda não salvas? As etapas já salvas serão mantidas.")) return;
                      setNewSubtaskAssignees([]);
                      if (assignedDraft && templateDraft) {
                        setTemplateDraft({
                          ...templateDraft,
                          steps: templateDraft.steps.map((s) => ({ ...s, assigneeId: null, assigneeIds: [] })),
                        });
                      }
                    }
                    setClientDocumentRequest(false);
                    setClientPortalVisible(false);
                  }
                  setClientId(next);
                }}
              >
                <SelectTrigger><SelectValue placeholder={taskClientIds ? "Selecionar cliente" : "Nenhum"} /></SelectTrigger>
                <SelectContent>
                  {!taskClientIds && <SelectItem value="none">Nenhum</SelectItem>}
                  {clients?.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs">Responsável</Label>
              <Select disabled={individual} value={assigneeId || "none"} onValueChange={(v) => setAssigneeId(v === "none" ? "" : v)}>
                <SelectTrigger><SelectValue placeholder="Ninguém" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Ninguém</SelectItem>
                  {profiles?.map(p => <SelectItem key={p.id} value={p.id}>{p.full_name || p.email}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          {clientId && !isStaticPreview && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {individual
                ? "Você vê as suas etapas. A equipe Jacoby define quem participa do cartão."
                : "Nos acessos individuais, cada pessoa recebe por e-mail apenas as etapas atribuídas a ela. Sem subtarefas, o aviso vai para os acessos individuais do responsável e dos colaboradores."}
              {" "}O resumo de atrasos chega às 8h (horário de Brasília).
            </p>
          )}
          {clientId && !individual && (
            <div className="space-y-2 rounded-md border border-primary/20 bg-primary/5 p-3">
              <p className="text-sm font-medium">Solicitação de documento no portal</p>
              <p className="text-xs text-muted-foreground">
                Para pedir um documento a um único acesso de Gestão de Processos, use Arquivos → Solicitar documento.
              </p>
              {task?.client_document_submitted_at && task.client_id === clientId && (
                <p className="rounded-md border border-primary/20 bg-background p-2 text-sm font-medium text-primary">
                  Cliente concluiu o envio em{" "}
                  {format(new Date(task.client_document_submitted_at), "dd/MM/yyyy 'às' HH:mm")}.{" "}
                  Confira os documentos na aba Arquivos.
                </p>
              )}
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={clientDocumentRequest}
                  onCheckedChange={(checked) => {
                    const enabled = Boolean(checked);
                    setClientDocumentRequest(enabled);
                    if (enabled) setClientPortalVisible(true);
                  }}
                />
                Solicitar documento a este cliente
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
                <Checkbox
                  checked={clientPortalVisible}
                  disabled={!clientDocumentRequest}
                  onCheckedChange={(checked) => setClientPortalVisible(Boolean(checked))}
                />
                Exibir a solicitação no portal do cliente
              </label>
              <p className="text-xs text-muted-foreground">
                O cliente recebe um aviso no portal e vê o título, a descrição, o prazo e os
                arquivos. A Juliana recebe um aviso no sino assim que o cliente anexa um documento.
                Quando o cliente confirma o envio, o aviso é substituído pela confirmação e a tarefa
                continua aberta para conferência.
              </p>
            </div>
          )}

          <div className="space-y-2">
            <Label>Descrição</Label>
            <RichTextEditor
              value={description}
              onChange={setDescription}
              placeholder="Descreva a tarefa..."
              minHeight={100}
            />
          </div>

          {!currentTaskId && !templateDraft && (
            <div className="space-y-3 rounded-md border bg-muted/20 p-3">
              <label className="flex items-center gap-2 text-sm font-medium">
                <Checkbox checked={recurrenceEnabled} onCheckedChange={(v) => setRecurrenceEnabled(!!v)} />
                Criar como tarefa recorrente
              </label>
              {recurrenceEnabled && (
                <div className="space-y-3">
                  <div className="space-y-2">
                    <Label className="text-xs">Dias da semana</Label>
                    <div className="flex flex-wrap gap-1.5">
                      {["Dom","Seg","Ter","Qua","Qui","Sex","Sáb"].map((label, idx) => {
                        const active = recurrenceDays.includes(idx);
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => setRecurrenceDays(active ? recurrenceDays.filter(d => d !== idx) : [...recurrenceDays, idx].sort())}
                            className={`rounded-md border px-3 py-1 text-xs transition ${active ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted"}`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2">
                      <Label className="text-xs">Repetir até</Label>
                      <Input type="date" value={recurrenceEnd} onChange={(e) => setRecurrenceEnd(e.target.value)} />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label className="text-xs">Prazo personalizado por dia (dias após a ocorrência)</Label>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {recurrenceDays.map(wd => {
                        const labels = ["Dom","Seg","Ter","Qua","Qui","Sex","Sáb"];
                        return (
                          <div key={wd} className="flex items-center gap-2">
                            <span className="w-10 text-xs text-muted-foreground">{labels[wd]}</span>
                            <Input
                              type="number"
                              min={0}
                              max={30}
                              value={recurrenceOffsets[wd] ?? 0}
                              onChange={(e) => setRecurrenceOffsets({ ...recurrenceOffsets, [wd]: Math.max(0, Number(e.target.value) || 0) })}
                              className="h-8 w-16"
                            />
                            <span className="text-xs text-muted-foreground">d</span>
                          </div>
                        );
                      })}
                    </div>
                    <p className="text-xs text-muted-foreground">Ex.: Seg=1 → tarefa de segunda vence na terça. Use 0 para vencer no próprio dia.</p>
                  </div>
                </div>
              )}
            </div>
          )}

          {(

            <Tabs defaultValue={!focusStepId && task?.client_document_submitted_at ? "files" : "subtasks"}>
              <TabsList className="h-auto max-w-full flex-wrap max-sm:[&>button]:px-2 max-sm:[&>button]:text-xs">
                <TabsTrigger value="subtasks">Subtarefas ({!currentTaskId && templateDraft ? templateDraft.steps.length : subtasks.length})</TabsTrigger>
                <TabsTrigger value="comments">Comentários ({comments.length})</TabsTrigger>
                <TabsTrigger value="files">Arquivos{attachments.length ? " (" + attachments.length + ")" : ""}</TabsTrigger>
              </TabsList>
              <TabsContent value="subtasks" className="space-y-2">
                {!currentTaskId && templateDraft && <>
              <SortableSubtaskList
                items={templateDraft.steps.map((step, index) => ({ ...step, id: templateStepIds[index] ?? `step-${index}` }))}
                onReorder={(next) => reorderTemplateSteps(next.map((step) => step.id))}
                className="space-y-2"
                renderItem={(step, { index, handleProps, isDragging }) => (
                  <div className={`group/step space-y-2 rounded-md border bg-background p-3 transition-shadow ${isDragging ? "shadow-lg ring-1 ring-primary/40" : ""}`}>
                    <div className="flex items-center gap-2">
                      <SubtaskDragHandle handleProps={handleProps} className="h-8 w-5" label={`Arrastar etapa ${index + 1}`} />
                      <span className="w-5 text-xs text-muted-foreground">{index + 1}.</span>
                      <Input aria-label={`Etapa ${index + 1} do novo processo`} className="h-8 text-sm" value={step.title} onChange={event => setTemplateDraft({ ...templateDraft, steps: templateDraft.steps.map((item, i) => i === index ? { ...item, title: event.target.value } : item) })} />
                      {!step.notes && templateNotesEditing !== step.id && (
                        <Button type="button" size="icon" variant="ghost" className="h-8 w-8 shrink-0" title="Adicionar descrição" aria-label={`Adicionar descrição à etapa ${index + 1}`} onClick={() => setTemplateNotesEditing(step.id)}><AlignLeft className="h-3.5 w-3.5" /></Button>
                      )}
                      <Button type="button" size="icon" variant="ghost" className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive" title="Remover etapa" aria-label={`Remover etapa ${index + 1}`} onClick={() => removeTemplateStep(index)}><X className="h-3.5 w-3.5" /></Button>
                    </div>
                    <SubtaskNotesInline
                      value={step.notes}
                      editing={templateNotesEditing === step.id}
                      onEditingChange={(v) => setTemplateNotesEditing(v ? step.id : null)}
                      onSave={(next) => setTemplateDraft({ ...templateDraft, steps: templateDraft.steps.map((item, i) => i === index ? { ...item, notes: next || null } : item) })}
                      className="pl-12"
                      textClassName="text-xs"
                    />
                    <div className="grid grid-cols-1 gap-2 pl-12 sm:grid-cols-2">
                      <div className="space-y-1"><Label className="text-xs">Prazo da etapa</Label><Input type="date" aria-label={`Prazo da etapa ${index + 1}`} value={templateStepDates[index] || ""} onChange={event => setTemplateStepDates(dates => templateDraft.steps.map((_, i) => i === index ? event.target.value : dates[i] || ""))} /></div>
                      <div className="min-w-0 space-y-1">
                        <Label className="text-xs">Responsáveis da etapa</Label>
                        <SubtaskAssigneePicker
                          label={"Responsáveis da etapa " + (index + 1)}
                          profiles={profiles}
                          clientId={clientId}
                          clientName={clientName}
                          value={step.assigneeIds ?? []}
                          onChange={(ids) => setTemplateDraft({
                            ...templateDraft,
                            steps: templateDraft.steps.map((item, i) => i === index
                              ? { ...item, assigneeId: ids[0] ?? null, assigneeIds: ids }
                              : item),
                          })}
                        />
                      </div>
                    </div>
                  </div>
                )}
              />
              <p className="text-xs text-muted-foreground">Você pode definir cada etapa agora ou depois de criar o card. Ajustes deste roteiro não alteram o modelo salvo.</p>
                </>}
                <SortableSubtaskList
                  items={subtasks}
                  onReorder={(next) => void reorderSubtasks(next)}
                  className="space-y-2"
                  renderItem={(s, { handleProps, isDragging }) => {
                  const dueStr = s.due_date ? format(new Date(s.due_date), "yyyy-MM-dd") : "";
                  const historyOpen = subDueOpen[s.id];
                  const history = subDueChanges[s.id] ?? [];

                  const assignees = subtaskAssigneeIds(s).map((id) => {
                    const person = profiles?.find((profile) => profile.id === id);
                    return person?.full_name || person?.email || "Acesso indisponível";
                  });
                  return (
                    <div className={`group/sub space-y-1.5 rounded-md border bg-muted/30 px-2 py-2 transition-shadow ${isDragging ? "bg-background shadow-lg ring-1 ring-primary/40" : ""}`}>
                      <div className="flex items-start gap-2">
                        <SubtaskDragHandle handleProps={handleProps} className="mt-0.5 h-6 w-5" />
                        <Checkbox className="mt-1" checked={s.done} onCheckedChange={() => toggleSubtask(s)} aria-label={s.done ? "Marcar como pendente" : "Marcar como concluída"} />
                        <div className="min-w-0 flex-1">
                          {editingSubtaskId === s.id ? (
                            <div onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); subtaskTitleCancelled.current = true; setEditingSubtaskId(null); } }}>
                              <RichTextEditor
                                value={subtaskTitleDraft}
                                onChange={setSubtaskTitleDraft}
                                onBlur={() => void saveSubtaskTitle()}
                                onSubmit={() => void saveSubtaskTitle()}
                                autoFocus
                                placeholder="Título da subtarefa (Enter salva · Esc cancela)"
                                minHeight={32}
                              />
                            </div>
                          ) : (
                            <div
                              role="button"
                              tabIndex={0}
                              title="Clique para editar o título"
                              onClick={() => startEditSubtaskTitle(s)}
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); startEditSubtaskTitle(s); } }}
                              className={`cursor-text break-words rounded px-1 text-sm transition hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${s.done ? "line-through text-muted-foreground" : ""}`}
                            >
                              <RichTextView html={s.title} />
                            </div>
                          )}
                          <SubtaskNotesInline
                            value={s.notes}
                            editing={notesEditingId === s.id}
                            onEditingChange={(v) => setNotesEditingId(v ? s.id : null)}
                            onSave={(next) => void updateSubtaskNotes(s, next)}
                            className="mt-0.5"
                            textClassName="text-xs leading-snug"
                          />
                        </div>
                        <div className="flex shrink-0 items-center opacity-60 transition group-hover/sub:opacity-100 focus-within:opacity-100">
                          {!s.notes && notesEditingId !== s.id && (
                            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setNotesEditingId(s.id)} title="Adicionar descrição" aria-label="Adicionar descrição"><AlignLeft className="h-3.5 w-3.5" /></Button>
                          )}
                          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => startEditSubtaskTitle(s)} title="Editar título" aria-label="Editar título"><Pencil className="h-3.5 w-3.5" /></Button>
                          {canDeleteSubtask(s) && (
                            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => deleteSubtask(s.id)} title="Remover" aria-label="Remover subtarefa"><X className="h-3.5 w-3.5" /></Button>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pl-[3.25rem]">
                        {individual || s.document_individual ? (
                          <span className="break-words text-xs font-medium text-primary">
                            {individual ? "Atribuída a você" : assignees.join(", ") || "Pedido individual"}
                          </span>
                        ) : clientChanged ? (
                          <span className="text-xs text-muted-foreground">Salve o novo cliente para editar os responsáveis desta etapa.</span>
                        ) : (
                          <SubtaskAssigneePicker
                            inline
                            label={"Responsáveis de " + s.title}
                            profiles={profiles}
                            clientId={clientId}
                            clientName={clientName}
                            value={subtaskAssigneeIds(s)}
                            onChange={(ids) => updateSubtaskAssignees(s, ids)}
                          />
                        )}
                        <Label className="text-[10px] text-muted-foreground">Prazo</Label>
                        <Input
                          type="date"
                          value={dueStr}
                          onChange={(e) => updateSubtaskDue(s, e.target.value)}
                          className="h-7 w-52 text-xs"
                        />
                        {s.due_date && (
                          <Button
                            type="button" size="sm" variant="ghost"
                            className="h-7 px-2 text-xs text-muted-foreground"
                            onClick={() => {
                              const reason = window.prompt("Motivo para remover o prazo? (opcional)") ?? "";
                              void updateSubtaskDue(s, "", reason);
                            }}
                          >
                            Indefinido
                          </Button>
                        )}
                        <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => toggleSubDueHistory(s.id)}>
                          {historyOpen ? <ChevronDown className="mr-1 h-3 w-3" /> : <ChevronRight className="mr-1 h-3 w-3" />}
                          Alterações
                        </Button>
                      </div>
                      {currentTaskId && <div className="pl-2 sm:pl-[3.25rem]">
                        <SubtaskDocuments focus={focusStepId === s.id} taskId={currentTaskId} step={s} profiles={profiles}
                        onRequest={(request) => setSubtasks((current) =>
                          current.map((item) => item.id === s.id ? { ...item, ...request } : item))} />
                      </div>}
                      {historyOpen && (
                        <div className="ml-[3.25rem] space-y-1 border-l pl-2">
                          {history.length === 0 ? (
                            <p className="text-[11px] text-muted-foreground">Sem alterações registradas.</p>
                          ) : history.map(h => (
                            <div key={h.id} className="text-[11px] text-muted-foreground">
                              <span className="font-medium text-foreground">{h.old_due_date ? format(new Date(h.old_due_date), "dd/MM/yyyy") : "sem prazo"}</span>
                              {" → "}
                              <span className="font-medium text-foreground">{h.new_due_date ? format(new Date(h.new_due_date), "dd/MM/yyyy") : "sem prazo"}</span>
                              {h.reason ? <> — {h.reason}</> : null}
                              <span className="ml-2 opacity-60">{format(new Date(h.created_at), "dd/MM/yyyy")}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                }}
                />
                <div className="flex flex-wrap gap-2">
                  <Input placeholder="Nova subtarefa" value={newSubtask} onChange={(e) => setNewSubtask(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addSubtask()} className="min-w-[180px] flex-1" />
                  <Input type="date" value={newSubtaskDue} onChange={(e) => setNewSubtaskDue(e.target.value)} className="w-52" title="Prazo (opcional)" />
                  <SubtaskAssigneePicker
                    label="Responsáveis da nova subtarefa"
                    profiles={profiles}
                    clientId={clientId}
                    clientName={clientName}
                    value={newSubtaskAssignees}
                    onChange={setNewSubtaskAssignees}
                    className="w-48 max-w-full"
                  />
                  <Button onClick={addSubtask} size="icon"><Plus className="h-4 w-4" /></Button>
                </div>
                {(newSubtask.trim() || newSubtaskNotes) && (
                  <Textarea
                    aria-label="Descrição da nova subtarefa"
                    placeholder="Descrição da etapa (opcional). Ela acompanha o prazo no e-mail dos responsáveis."
                    value={newSubtaskNotes}
                    onChange={(event) => setNewSubtaskNotes(event.target.value)}
                    className="min-h-16 text-sm"
                  />
                )}
                {!individual && !templateDraft && (newSubtask.trim() || newStepRequest !== null) && (
                  <div className="space-y-2">
                    <label className="flex items-center gap-2 text-xs font-medium">
                      <Checkbox checked={newStepRequest !== null} onCheckedChange={(checked) => setNewStepRequest(checked ? "" : null)} />
                      Solicitar documentos aos responsáveis desta subtarefa
                    </label>
                    {newStepRequest !== null && <Textarea aria-label="Pedido da nova subtarefa" maxLength={2000}
                      placeholder="Ex. Anexar a licença e o comprovante até o prazo desta etapa."
                      value={newStepRequest} onChange={(event) => setNewStepRequest(event.target.value)} />}
                  </div>
                )}
                <p className="text-[11px] text-muted-foreground">Use + para adicionar a subtarefa. Clique nos nomes para alterar os responsáveis ou em Anexar arquivos para incluir documentos.</p>

              </TabsContent>

              <TabsContent value="comments" className="space-y-2">
                <div className="max-h-72 space-y-2 overflow-y-auto">
                  {comments.map(c => {
                    const author = profiles?.find(p => p.id === c.author_id);
                    const isOpen = openComments[c.id] ?? false;
                    const headTitle = c.title?.trim() || (c.body.split("\n")[0].slice(0, 60) || "Anotação");
                    return (
                      <Collapsible
                        key={c.id}
                        open={isOpen}
                        onOpenChange={(o) => setOpenComments((s) => ({ ...s, [c.id]: o }))}
                        className="rounded-md border bg-muted/30"
                      >
                        <div className="flex items-center gap-1 px-2 py-1.5">
                          <CollapsibleTrigger asChild>
                            <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0">
                              {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                            </Button>
                          </CollapsibleTrigger>
                          <CollapsibleTrigger asChild>
                            <button className="flex-1 truncate text-left text-sm font-medium">
                              {headTitle}
                            </button>
                          </CollapsibleTrigger>
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            {format(new Date(c.created_at), "dd/MM/yyyy")}
                          </span>
                          <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0" onClick={() => deleteComment(c.id)}>
                            <X className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                        <CollapsibleContent className="border-t px-3 py-2 text-sm">
                          <div className="mb-1 text-xs text-muted-foreground">
                            {author?.full_name || author?.email || "Usuário"}
                          </div>
                          <p className="whitespace-pre-wrap">{c.body}</p>
                        </CollapsibleContent>
                      </Collapsible>
                    );
                  })}
                </div>
                <div className="space-y-2 rounded-md border bg-muted/10 p-2">
                  <Input
                    placeholder="Título da anotação (opcional)"
                    value={newCommentTitle}
                    onChange={(e) => setNewCommentTitle(e.target.value)}
                  />
                  <div className="flex gap-2">
                    <Textarea
                      rows={2}
                      placeholder="Escreva a anotação"
                      value={newComment}
                      onChange={(e) => setNewComment(e.target.value)}
                    />
                    <Button onClick={addComment} size="icon" className="self-stretch"><Send className="h-4 w-4" /></Button>
                  </div>
                </div>
              </TabsContent>
              <TabsContent value="files" className="space-y-2">
                {!individual && (
                  <IndividualDocumentRequest
                    key={clientId}
                    clientId={clientId}
                    clientName={clientName}
                    profiles={profiles}
                    blocked={clientChanged && clientId
                      ? "Salve a mudança de cliente e abra o cartão novamente."
                      : status === "done" || task?.completed_at
                        ? "Reabra a tarefa para solicitar documentos."
                        : undefined}
                    submit={createIndividualRequest}
                  />
                )}
                {currentTaskId && (subtasks.length > 0 || chooseDestination) && (
                  <label className="block space-y-1 text-xs font-medium">
                    <span>Local dos arquivos</span>
                    <select className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                      aria-label="Local dos arquivos" value={chooseDestination ? "choose" : fileStep?.id ?? ""}
                      onChange={(e) => setFileStepId(e.target.value)}>
                      {chooseDestination && <option value="choose" disabled>Escolha onde anexar</option>}
                      <option value="">Arquivos gerais da tarefa</option>
                      {subtasks.map((s) => <option key={s.id} value={s.id}>
                        {s.document_individual ? "Individual" : "Subtarefa"} · {s.title}
                      </option>)}
                    </select>
                  </label>
                )}
                {chooseDestination ? (
                  <p className="text-xs text-muted-foreground">
                    {openRequests.length > 0 && individual
                      ? "Use Responder no pedido desejado. Só você e a equipe autorizada verão sua resposta."
                      : "Confira o destino antes de anexar. A etapa selecionada está indisponível."}
                  </p>
                ) : fileStep && currentTaskId ? (
                  <SubtaskDocuments key={fileStep.id} focus step={fileStep} taskId={currentTaskId} profiles={profiles}
                    onRequest={(request) => setSubtasks((current) =>
                      current.map((s) => s.id === fileStep.id ? { ...s, ...request } : s))} />
                ) : <>
                <p className="text-xs text-muted-foreground">Os arquivos gerais ficam visíveis para quem acessa a tarefa.</p>
                {attachments.map(a => (
                  <div key={a.id} className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2">
                    {a.mime_type === LINK_MIME ? <Link2 className="h-4 w-4 text-muted-foreground" /> : <Paperclip className="h-4 w-4 text-muted-foreground" />}
                    <span className="flex-1 truncate text-sm">{a.file_name}</span>
                    <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => openAttachment(a)}><ExternalLink className="h-3.5 w-3.5" /></Button>
                    {a.mime_type !== LINK_MIME && <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => downloadAttachment(a)}><Download className="h-3.5 w-3.5" /></Button>}
                    <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => deleteAttachment(a)}><X className="h-3.5 w-3.5" /></Button>
                  </div>
                ))}
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-primary/40 bg-primary/5 py-3 text-sm font-medium text-primary hover:bg-primary/10">
                  <Paperclip className="h-4 w-4" /> {attachmentUploading ? "Enviando…" : "Anexar arquivos"}
                  <input
                    type="file"
                    multiple
                    disabled={attachmentUploading}
                    className="hidden"
                    onChange={(e) => {
                      const files = Array.from(e.currentTarget.files || []);
                      e.currentTarget.value = "";
                      void uploadFiles(files);
                    }}
                  />
                </label>
                </>}
                {currentTaskId && !fileStep && openRequests.length > 0 && (
                  <div className="space-y-1 pt-2">
                    <p className="text-xs font-medium">Pedidos em aberto por subtarefa</p>
                    {openRequests.map((s) => (
                      <button key={s.id} type="button" onClick={() => setFileStepId(s.id)}
                        className="flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm hover:bg-muted">
                        <span className="min-w-0 break-words">{s.title}
                          <span className="block text-xs text-muted-foreground">
                            {individual ? "Atribuído a você" : subtaskAssigneeIds(s).map((id) =>
                              profiles?.find((p) => p.id === id)?.full_name || "Responsável").join(", ")}
                            {s.due_date && " · " + format(new Date(s.due_date), "dd/MM/yyyy")}
                          </span>
                        </span>
                        <span className="shrink-0 text-xs font-medium text-primary">{individual ? "Responder" : "Ver pedido"}</span>
                      </button>
                    ))}
                  </div>
                )}
              </TabsContent>
            </Tabs>
          )}

          <div className="flex flex-wrap justify-between gap-2 pt-2">
            <div>
              {currentTaskId && canDeleteTask && (
                <Button variant="ghost" onClick={remove} className="text-destructive hover:text-destructive">
                  <Trash2 className="mr-2 h-4 w-4" /> Excluir
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
              <Button onClick={save} disabled={saving}>{saving ? "Salvando…" : templateDraft && !currentTaskId ? "Criar processo" : "Salvar"}</Button>
            </div>
          </div>
        </div>

        <AttachmentPreviewDialog
          open={!!previewAttachment}
          onOpenChange={(open) => {
            if (!open) setPreviewAttachment(null);
          }}
          attachment={previewAttachment}
        />
      </DialogContent>
    </Dialog>
  );
}

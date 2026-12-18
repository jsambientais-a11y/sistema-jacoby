import { useEffect, useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Download, MailPlus, Paperclip, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { individualProcesses } from "@/lib/process-client-access";
import { subtaskAssigneeIds } from "@/lib/subtask-assignees";
import {
  TASK_ATTACHMENT_BUCKET,
  uploadTaskAttachment,
  uploadTaskAttachmentBatch,
} from "@/lib/task-attachments";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

type DocumentFile = Database["public"]["Tables"]["subtask_attachments"]["Row"];
export type StepRequest = {
  document_request: string | null;
  document_request_id: string | null;
  document_individual?: boolean;
};
type Step = StepRequest & {
  id: string;
  done: boolean;
  assignee_id: string | null;
  assignee_ids: string[] | null;
};

type Props = {
  focus?: boolean;
  compact?: boolean;
  taskId: string;
  step: Step;
  onRequest: (request: StepRequest) => void;
  profiles?: { id: string; full_name: string | null }[];
};

export function SubtaskDocuments({ taskId, step, onRequest, profiles, focus, compact }: Props) {
  const { user, isAdmin, permissions, taskClientIds } = useAuth();
  const personal = individualProcesses(taskClientIds, permissions);
  const [open, setOpen] = useState(!!focus);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const region = useId();
  useEffect(() => {
    if (!focus) return;
    setOpen(true);
    const frame = requestAnimationFrame(() =>
      document.getElementById(region)?.scrollIntoView({ block: "center" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [focus, region]);
  const qc = useQueryClient();
  const people = subtaskAssigneeIds(step);
  const assigned = !!user && people.includes(user.id);
  const awaitingReply = assigned && !step.done && !!step.document_request_id;
  const query = useQuery<DocumentFile[]>({
    queryKey: ["step-documents", user?.id, taskId, step.id],
    enabled: open && !!user,
    staleTime: 0,
    refetchInterval: open ? 30000 : false,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("subtask_attachments")
        .select(
          "id,task_id,subtask_id,file_name,storage_path,mime_type,size_bytes,uploaded_by,created_at,request_id",
        )
        .eq("task_id", taskId)
        .eq("subtask_id", step.id)
        .order("created_at");
      if (error) throw error;
      return data ?? [];
    },
  });
  const files = query.isSuccess ? query.data : [];
  const replies = files.filter((f) => f.request_id && f.request_id === step.document_request_id);
  const mine = replies.some((f) => f.uploaded_by === user?.id);

  async function run(action: () => Promise<void>) {
    if (lock.current || !user) return;
    lock.current = true;
    setBusy(true);
    try {
      await action();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Não foi possível atualizar os documentos.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function saveRequest(next: string | null) {
    let update = supabase
      .from("subtasks")
      .update({ document_request: next })
      .eq("task_id", taskId)
      .eq("id", step.id);
    update = step.document_request_id
      ? update.eq("document_request_id", step.document_request_id)
      : update.is("document_request_id", null);
    const { error, data } = await update
      .select("document_request,document_request_id")
      .maybeSingle();
    if (error || !data)
      throw new Error("Não foi possível salvar o pedido. Reabra o cartão e confira a etapa.");
    onRequest(data);
    setDraft(null);
    void qc.invalidateQueries({ queryKey: ["subtasks"] });
    toast.success(
      next
        ? "Solicitação salva na subtarefa."
        : "Pedido encerrado. Os arquivos continuam na etapa.",
    );
  }

  function picker(reply: boolean, quick = false) {
    const label = reply && !quick ? "Enviar documentos" : "Anexar arquivos";
    return (
      <label
        className={
          "inline-flex cursor-pointer items-center gap-1 rounded-md font-medium focus-within:ring-2 focus-within:ring-ring " +
          (compact ? "px-1.5 py-1 text-[11px] " : "px-2.5 py-1.5 text-xs ") +
          (reply
            ? "bg-primary text-primary-foreground"
            : "border border-primary/20 bg-background text-primary hover:bg-primary/5")
        }
      >
        {reply ? <Upload className="size-3.5" /> : <Paperclip className="size-3.5" />}
        {label}
        <input
          type="file"
          multiple
          className="sr-only"
          aria-label={label}
          disabled={busy}
          onChange={(event) => {
            const selected = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (!selected.length || !user || (reply && !step.document_request_id)) return;
            setOpen(true);
            void run(async () => {
              // Do not send the file to Storage if this server cannot register the link.
              if (!query.isSuccess && !(await query.refetch()).isSuccess)
                throw new Error(
                  "Não foi possível consultar os anexos da etapa. Nenhum arquivo foi enviado.",
                );
              const uploaded = await uploadTaskAttachmentBatch(
                selected,
                async (file) => {
                  await uploadTaskAttachment({
                    client: supabase,
                    file,
                    taskId,
                    subtaskId: step.id,
                    userId: user.id,
                    requestId: reply ? (step.document_request_id ?? undefined) : undefined,
                  });
                },
                toast.error,
              );
              await query.refetch();
              if (uploaded)
                toast.success(
                  reply ? "Resposta enviada para conferência." : "Arquivos salvos na subtarefa.",
                );
            });
          }}
        />
      </label>
    );
  }

  async function download(file: DocumentFile) {
    const { data, error } = await supabase.storage
      .from(TASK_ATTACHMENT_BUCKET)
      .download(file.storage_path);
    if (error) throw new Error("Não foi possível baixar este documento.");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(data);
    link.download = file.file_name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  async function remove(file: DocumentFile) {
    if (!confirm("Remover da subtarefa o arquivo " + file.file_name + "?")) return;
    const { error } = await supabase.storage
      .from(TASK_ATTACHMENT_BUCKET)
      .remove([file.storage_path]);
    if (error) throw new Error("Não foi possível remover o arquivo.");
    const result = await supabase
      .from("subtask_attachments")
      .delete()
      .eq("subtask_id", step.id)
      .eq("id", file.id)
      .select("id")
      .maybeSingle();
    await query.refetch();
    if (result.error || !result.data)
      throw new Error("Confira a lista. A remoção do registro não foi confirmada.");
  }

  return (
    <div
      className="min-w-0 text-xs"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex flex-wrap items-center gap-1">
        {!(open && personal && awaitingReply) && picker(personal && awaitingReply, true)}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={region}
          onClick={() => setOpen(!open)}
          className={
            "inline-flex items-center gap-1 rounded-md px-1.5 py-1 font-medium hover:bg-muted " +
            (compact ? "text-[11px] " : "") +
            (step.document_request ? "bg-primary/10 text-primary" : "text-muted-foreground")
          }
        >
          {step.document_request
            ? compact
              ? "Pedido"
              : "Documentos solicitados"
            : compact
              ? "Arquivos"
              : "Documentos"}
          {files.length > 0 ? " (" + files.length + ")" : ""}
          <ChevronDown className={"size-3 " + (open ? "rotate-180" : "")} />
        </button>
        {!compact && !personal && !step.done && !step.document_request && draft === null && (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-primary/5"
            onClick={() => {
              setOpen(true);
              setDraft("");
            }}
          >
            <MailPlus className="size-3.5" />
            Solicitar documentos
          </button>
        )}
      </div>
      {!open && awaitingReply && (
        <button
          type="button"
          className="mt-1 flex items-center gap-1 rounded-md px-1 py-1 text-xs font-medium text-primary underline-offset-2 hover:underline"
          onClick={() => setOpen(true)}
        >
          <Upload className="size-3" />
          Responder pedido
        </button>
      )}
      {open && (
        <div id={region} className="mt-1 min-w-0 space-y-2 rounded-lg border bg-background p-2.5">
          {step.document_request && (
            <div className="space-y-2 rounded-md bg-primary/5 p-2">
              {step.document_individual && (
                <p className="text-xs font-semibold text-primary">
                  Pedido individual ·{" "}
                  {personal
                    ? "Seu acesso"
                    : (profiles?.find((p) => p.id === step.assignee_id)?.full_name ??
                      "Acesso exclusivo")}
                </p>
              )}
              <p className="whitespace-pre-wrap break-words font-medium">{step.document_request}</p>
              {query.isSuccess && (
                <p className="text-muted-foreground">
                  {step.done
                    ? "Subtarefa concluída"
                    : personal
                      ? mine
                        ? "Resposta enviada"
                        : "Aguardando seu envio"
                      : replies.length
                        ? "Arquivos recebidos neste pedido (" + replies.length + ")"
                        : "Aguardando envio"}
                </p>
              )}
              {assigned && !step.done && query.isSuccess && picker(true)}
            </div>
          )}
          {query.isError ? (
            <button
              type="button"
              className="text-destructive underline"
              onClick={() => void query.refetch()}
            >
              {["42P01", "42703", "PGRST204", "PGRST205"].includes(
                (query.error as { code?: string })?.code ?? "",
              )
                ? "Os anexos de subtarefas aguardam a atualização do banco. Tentar novamente"
                : "Falha ao carregar arquivos. Tentar novamente"}
            </button>
          ) : query.isPending ? (
            <p>Carregando arquivos…</p>
          ) : (
            <>
              {files.map((file) => (
                <div className="flex min-w-0 items-center gap-1" key={file.id}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium" title={file.file_name}>
                      {file.file_name}
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {file.request_id
                        ? file.request_id === step.document_request_id
                          ? "Resposta"
                          : "Resposta anterior"
                        : "Anexo"}
                      {" · "}
                      {file.uploaded_by === user?.id
                        ? "Você"
                        : profiles?.find((p) => p.id === file.uploaded_by)?.full_name ||
                          "Participante"}
                      {" · "}
                      {new Date(file.created_at).toLocaleDateString("pt-BR")}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={"Baixar " + file.file_name}
                    disabled={busy}
                    onClick={() => void run(() => download(file))}
                  >
                    <Download className="size-3.5" />
                  </Button>
                  {(isAdmin || file.uploaded_by === user?.id) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7 text-destructive"
                      aria-label={"Remover " + file.file_name}
                      disabled={busy}
                      onClick={() => void run(() => remove(file))}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-2">
                {!personal &&
                  (compact || step.document_request) &&
                  draft === null &&
                  !step.done && (
                    <button
                      type="button"
                      className="font-medium text-primary underline-offset-2 hover:underline"
                      onClick={() => setDraft(step.document_request ?? "")}
                    >
                      {step.document_request ? "Editar pedido" : "Solicitar documentos"}
                    </button>
                  )}
                {!personal && step.document_request && draft === null && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (confirm("Encerrar o pedido e manter os arquivos na subtarefa?"))
                        void run(() => saveRequest(null));
                    }}
                  >
                    Encerrar pedido
                  </button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {busy
                  ? "Aguarde…"
                  : personal && awaitingReply
                    ? "Só você e a equipe autorizada veem sua resposta. Até 10 MB por arquivo."
                    : "Arquivos de referência ficam visíveis para quem acessa esta etapa. Até 10 MB por arquivo."}
              </p>
            </>
          )}
          {!personal && query.isSuccess && draft !== null && (
            <div className="space-y-1.5">
              <Textarea
                aria-label="Documentos a solicitar"
                placeholder="Quais documentos os responsáveis devem enviar?"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                maxLength={2000}
              />
              <p className="text-muted-foreground">
                {people.length
                  ? "O pedido usa o prazo da etapa. Cada responsável recebe um aviso individual."
                  : "Selecione os responsáveis da etapa para enviar o pedido."}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    busy ||
                    !people.length ||
                    !draft.trim() ||
                    draft.trim() === step.document_request
                  }
                  onClick={() => void run(() => saveRequest(draft.trim()))}
                >
                  Salvar pedido
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setDraft(null)}
                >
                  Cancelar
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

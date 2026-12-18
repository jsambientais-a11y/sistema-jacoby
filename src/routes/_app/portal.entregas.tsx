import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  descriptionToPlainText,
  safeRequestDescription,
  hasResponseFile,
  isPortalRequest,
} from "@/lib/portal-document-requests";
import {
  createTaskUploadLock,
  uploadTaskAttachment,
  uploadTaskAttachmentBatch,
} from "@/lib/task-attachments";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { addMonths, format, parseISO, subMonths } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Paperclip,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { type Task, useClients, useTasks } from "@/hooks/use-data";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export const Route = createFileRoute("/_app/portal/entregas")({
  validateSearch: (search: Record<string, unknown>): { request?: string } => ({
    request: typeof search.request === "string" ? search.request : undefined,
  }),
  component: ClientDeliveriesPage,
});

function ClientDeliveriesPage() {
  const { request } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data: clients = [] } = useClients();
  const { isClient, clientId: linkedClientId, user } = useAuth();
  const { data: tasks = [] } = useTasks();
  const [previewId, setClientId] = useState("");
  const [month, setMonth] = useState(new Date());
  const [selectedDate, setSelectedDate] = useState(() => format(new Date(), "yyyy-MM-dd"));
  const clientId = isClient ? linkedClientId : previewId || clients[0]?.id;
  const client = clients.find((item) => item.id === clientId);
  const deliveries = useMemo(
    () => tasks.filter((task) => isPortalRequest(task, clientId)),
    [tasks, clientId],
  );
  const selectedTask = deliveries.find((task) => task.id === request);
  const openRequest = (id?: string) => void navigate({ search: { request: id }, replace: true });

  const selectDate = (value: string) => {
    setSelectedDate(value);
    if (value) setMonth(new Date(`${value}T12:00:00`));
  };

  const dueState = (dueDate: string | null) => {
    if (!dueDate) return { label: "Sem prazo", cls: "bg-muted text-muted-foreground" };
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const due = parseISO(dueDate);
    due.setHours(0, 0, 0, 0);
    const days = Math.round((due.getTime() - today.getTime()) / 86_400_000);
    if (days < 0)
      return {
        label: `Vencido há ${Math.abs(days)} dia${Math.abs(days) === 1 ? "" : "s"}`,
        cls: "bg-destructive text-destructive-foreground",
      };
    if (days === 0)
      return { label: "Vence hoje", cls: "bg-destructive/90 text-destructive-foreground" };
    if (days === 1) return { label: "Vence amanhã", cls: "bg-amber-500 text-amber-950" };
    if (days <= 7) return { label: `Vence em ${days} dias`, cls: "bg-amber-500/90 text-amber-950" };
    return {
      label: `Prazo: ${format(due, "dd/MM/yyyy")}`,
      cls: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
    };
  };
  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <header>
        <p className="text-sm font-medium text-primary">Portal do Cliente</p>
        <h1 className="text-2xl font-bold">Solicitações de documentos</h1>
        <p className="text-sm text-muted-foreground">
          Veja somente os documentos solicitados pela equipe Jacoby e seus respectivos prazos.
        </p>
      </header>
      {isClient ? (
        <Card className="p-4">
          <p className="text-sm text-muted-foreground">Cliente vinculado</p>
          <p className="mt-1 font-semibold">{client?.name ?? "Cliente não vinculado"}</p>
        </Card>
      ) : (
        <Card className="p-4">
          <p className="mb-2 text-sm font-medium">Cliente</p>
          <Select value={clientId ?? ""} onValueChange={setClientId}>
            <SelectTrigger className="max-w-md">
              <SelectValue placeholder="Selecione o cliente" />
            </SelectTrigger>
            <SelectContent>
              {clients.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Card>
      )}
      {!clientId ? (
        <Empty text="Cadastre ou selecione um cliente para ver as solicitações." />
      ) : (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
            <div>
              <h2 className="font-semibold">Documentos solicitados para {client?.name}</h2>
              <p className="text-sm capitalize text-muted-foreground">
                {format(month, "MMMM 'de' yyyy", { locale: ptBR })}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <label className="sr-only" htmlFor="delivery-date">
                Escolher data
              </label>
              <Input
                id="delivery-date"
                type="date"
                value={selectedDate}
                onChange={(event) => selectDate(event.target.value)}
                className="h-9 w-[150px]"
              />
              <Button
                size="icon"
                variant="outline"
                aria-label="Mês anterior"
                onClick={() => setMonth((current) => subMonths(current, 1))}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  const today = new Date();
                  setMonth(today);
                  setSelectedDate(format(today, "yyyy-MM-dd"));
                }}
              >
                Hoje
              </Button>
              <Button
                size="icon"
                variant="outline"
                aria-label="Próximo mês"
                onClick={() => setMonth((current) => addMonths(current, 1))}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <div className="divide-y">
            {deliveries.length ? (
              [...deliveries]
                .sort((a, b) => (a.due_date || "").localeCompare(b.due_date || ""))
                .map((task) => {
                  const deadline = task.client_document_submitted_at
                    ? {
                        label: "Envio concluído · Em conferência",
                        cls: "bg-emerald-100 text-emerald-900",
                      }
                    : dueState(task.due_date);
                  return (
                    <button
                      key={task.id}
                      onClick={() => openRequest(task.id)}
                      className="flex w-full items-start gap-3 p-4 text-left hover:bg-muted/40"
                    >
                      <FileText className="mt-0.5 h-5 w-5 text-primary" />
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{task.title}</span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-semibold ${deadline.cls}`}
                          >
                            {deadline.label}
                          </span>
                        </span>
                        <span className="mt-1 block whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]">
                          {descriptionToPlainText(task.description) ||
                            "Abra para ver os detalhes da solicitação."}
                        </span>
                      </span>
                    </button>
                  );
                })
            ) : (
              <Empty text="Nenhum documento foi solicitado no momento." />
            )}
          </div>
        </Card>
      )}
      {user && selectedTask && (
        <RequestDialog
          key={`${user.id}:${selectedTask.id}`}
          task={selectedTask}
          userId={user.id}
          isClient={isClient}
          onClose={() => openRequest()}
        />
      )}
    </div>
  );
}
function Empty({ text }: { text: string }) {
  return <Card className="p-10 text-center text-sm text-muted-foreground">{text}</Card>;
}

function RequestDialog({
  task,
  userId,
  isClient,
  onClose,
}: {
  task: Task;
  userId: string;
  isClient: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadLock = useRef(createTaskUploadLock());
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const {
    data: files = [],
    isPending,
    isError,
    refetch,
  } = useQuery<
    {
      id: string;
      file_name: string;
      storage_path: string;
      uploaded_by: string | null;
      created_at: string;
    }[]
  >({
    refetchOnMount: "always",
    queryKey: [
      "request-files",
      userId,
      task.id,
      task.client_document_requested_at,
      task.client_document_submitted_at,
    ],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("attachments")
        .select("id,file_name,storage_path,uploaded_by,created_at")
        .eq("task_id", task.id)
        .order("created_at");
      if (error) throw error;
      return data ?? [];
    },
  });
  const busy = uploading || submitting;
  const submittedAt = task.client_document_submitted_at;
  const hasResponse = hasResponseFile(files, userId, task.client_document_requested_at);
  const description = safeRequestDescription(task.description);

  async function uploadResponse(selected: File[]) {
    if (!selected.length || busy || submittedAt) return;
    try {
      await uploadLock.current(async () => {
        setUploading(true);
        try {
          const count = await uploadTaskAttachmentBatch(
            selected,
            async (file) => {
              await uploadTaskAttachment({ client: supabase, file, taskId: task.id, userId });
            },
            (message) => toast.error(message),
          );
          await refetch();
          if (count === selected.length)
            toast.success(count === 1 ? "Documento anexado." : "Documentos anexados.");
        } finally {
          setUploading(false);
        }
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Não foi possível anexar o documento.");
    }
  }

  async function submitResponse() {
    if (!isClient || busy || submittedAt || !hasResponse || isError || task.is_demo) return;
    setSubmitting(true);
    try {
      const { data, error } = await supabase.rpc("submit_client_document_request", {
        target_task_id: task.id,
      });
      if (error || !data) {
        toast.error(
          error?.code === "P0001"
            ? error.message
            : "Envio não confirmado. Confira os anexos e tente novamente.",
        );
        void refetch();
        return;
      }
      qc.setQueryData<Task[]>(["tasks"], (rows) =>
        rows?.map((row) =>
          row.id === task.id ? { ...row, client_document_submitted_at: data } : row,
        ),
      );
      window.dispatchEvent(new Event("jacoby:document-submitted"));
      toast.success("Envio concluído. A equipe Jacoby foi avisada.");
    } catch {
      toast.error("Falha na conexão. Confira a situação da solicitação antes de tentar de novo.");
    } finally {
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      setSubmitting(false);
    }
  }

  async function downloadResponse(file: { file_name: string; storage_path: string }) {
    const { data, error } = await supabase.storage
      .from("task-attachments")
      .createSignedUrl(file.storage_path, 600, { download: file.file_name });
    if (error || !data?.signedUrl)
      return toast.error(error?.message || "Não foi possível baixar o arquivo.");
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-xl p-4 [overflow-wrap:anywhere] sm:p-6">
        <DialogHeader className="min-w-0 text-left">
          <DialogTitle className="pr-6">{task.title}</DialogTitle>
          <DialogDescription asChild>
            <div
              className="whitespace-pre-wrap [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5 [&_a]:underline [&_a]:text-primary [&_pre]:whitespace-pre-wrap"
              dangerouslySetInnerHTML={{
                __html: description || "Solicitação de documentos da Jacoby",
              }}
            />
          </DialogDescription>
        </DialogHeader>
        {task.due_date && (
          <p className="text-sm text-muted-foreground">
            Prazo: {format(parseISO(task.due_date), "dd/MM/yyyy")}
          </p>
        )}
        <div className="min-w-0 space-y-3 border-t pt-4">
          <p className="font-medium">Arquivos da solicitação e resposta</p>
          {isPending && (
            <p className="text-sm" role="status">
              Carregando arquivos…
            </p>
          )}
          {isError && (
            <p role="alert" className="text-sm">
              Não foi possível consultar os anexos.{" "}
              <Button size="sm" variant="link" onClick={() => void refetch()}>
                Tentar novamente
              </Button>
            </p>
          )}
          {files.map((file) => (
            <div key={file.id} className="flex items-center gap-2 rounded border p-2 text-sm">
              <Paperclip className="h-4 w-4 shrink-0 text-primary" />
              <span className="min-w-0 flex-1">
                {file.file_name}
                {file.uploaded_by === userId && (
                  <span className="block text-xs text-muted-foreground">Anexado por você</span>
                )}
              </span>
              <Button size="sm" variant="outline" onClick={() => void downloadResponse(file)}>
                <Download className="mr-1 h-3.5 w-3.5" />
                Baixar
              </Button>
            </div>
          ))}
          {submittedAt ? (
            <div
              className="rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm"
              role="status"
            >
              <p className="flex items-center gap-2 font-semibold text-primary">
                <CheckCircle2 className="h-4 w-4" />
                Envio concluído em {format(parseISO(submittedAt), "dd/MM/yyyy 'às' HH:mm")}
              </p>
              <p className="mt-1">Aguardando conferência da equipe Jacoby.</p>
            </div>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {task.is_demo
                  ? "Solicitação de demonstração. Não gera aviso para a equipe."
                  : isClient
                    ? "A Jacoby recebe um aviso ao anexar o documento. Depois do último arquivo, clique em Concluir envio para confirmar a entrega."
                    : "Os arquivos anexados aqui ficam disponíveis para o cliente."}
              </p>
              <input
                hidden
                ref={fileInput}
                type="file"
                multiple
                disabled={busy}
                onChange={(event) => {
                  const selected = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = "";
                  void uploadResponse(selected);
                }}
              />
              <div className="flex flex-col gap-2 sm:flex-row sm:justify-between">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => fileInput.current?.click()}
                >
                  <Upload className="mr-2 h-4 w-4" />
                  {uploading ? "Anexando…" : "Anexar documentos"}
                </Button>
                {isClient && !task.is_demo && (
                  <Button
                    type="button"
                    disabled={busy || !hasResponse || isError}
                    onClick={() => void submitResponse()}
                  >
                    <CheckCircle2 className="mr-2 h-4 w-4" />
                    {submitting ? "Concluindo…" : "Concluir envio"}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

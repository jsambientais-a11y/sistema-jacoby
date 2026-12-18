import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { refreshTaskProfiles } from "@/hooks/use-data";
import { MailPlus } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export type IndividualRequest = {
  recipient: string;
  title: string;
  due: string;
  instructions: string;
};

type Props = {
  clientId: string;
  clientName?: string;
  profiles?: { id: string; full_name: string | null }[];
  blocked?: string;
  submit: (request: IndividualRequest) => Promise<boolean>;
};

export function IndividualDocumentRequest({
  clientId,
  clientName,
  profiles,
  blocked,
  submit,
}: Props) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [recipient, setRecipient] = useState("");
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const recipients = useQuery<string[]>({
    queryKey: ["document-recipients", user?.id, clientId],
    enabled: expanded && !!clientId && !blocked,
    retry: false,
    staleTime: 0,
    queryFn: async () => {
      const [{ data, error }] = await Promise.all([
        supabase.rpc("individual_document_recipients", { _client_id: clientId }),
        refreshTaskProfiles(qc),
      ]);
      if (error) throw error;
      return data ?? [];
    },
  });
  const users = (profiles ?? [])
    .filter((p) => recipients.data?.includes(p.id) && p.full_name?.trim())
    .sort((a, b) => a.full_name!.localeCompare(b.full_name!, "pt-BR"));
  const valid =
    recipients.isSuccess &&
    users.some((p) => p.id === recipient) &&
    !!title.trim() &&
    !!due &&
    !blocked;
  const save = async () => {
    if (!valid || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      if (
        await submit({
          recipient,
          title: title.trim(),
          due,
          instructions: notes.trim() || title.trim(),
        })
      ) {
        setRecipient("");
        setTitle("");
        setDue("");
        setNotes("");
        setExpanded(false);
      }
    } catch {
      toast.error(
        "Não foi possível confirmar o pedido. Confira a subtarefa e o acesso antes de repetir.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      <Button
        type="button"
        size="sm"
        variant={expanded ? "secondary" : "outline"}
        className="w-full text-primary"
        aria-expanded={expanded}
        disabled={busy}
        onClick={() => setExpanded(!expanded)}
      >
        <MailPlus className="size-4" /> Solicitar documento
      </Button>
      {expanded && (
        <div className="space-y-3 rounded-lg border bg-muted/25 p-3">
          {blocked || !clientId ? (
            <p className="text-sm">
              {blocked || "Selecione o cliente da tarefa para consultar os acessos individuais."}
            </p>
          ) : recipients.isError ? (
            <p className="text-sm text-destructive">
              A lista de acessos individuais está indisponível.{" "}
              <button type="button" className="underline" onClick={() => void recipients.refetch()}>
                Tentar novamente
              </button>
            </p>
          ) : recipients.isPending || recipients.isFetching || !profiles ? (
            <p className="text-sm">Consultando acessos…</p>
          ) : !users.length ? (
            <p className="text-sm">
              Este cliente ainda não tem um acesso individual ativo em Gestão de Processos.
            </p>
          ) : (
            <>
              <div>
                <p className="text-sm font-semibold">
                  Pedido individual{clientName ? " · " + clientName : ""}
                </p>
                <p className="text-xs text-muted-foreground">
                  Cria uma subtarefa com prazo próprio. Apenas o acesso escolhido recebe o pedido. A
                  equipe autorizada acompanha a resposta.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-[1fr_11rem]">
                <Label className="block space-y-1">
                  <span>Acesso do cliente</span>
                  <select
                    aria-label="Acesso do cliente"
                    className="h-9 w-full rounded-md border bg-background px-2 font-normal"
                    value={recipient}
                    disabled={busy}
                    onChange={(e) => setRecipient(e.target.value)}
                  >
                    <option value="">Selecione um acesso</option>
                    {users.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name}
                      </option>
                    ))}
                  </select>
                </Label>
                <Label className="block space-y-1">
                  <span>Prazo do pedido</span>
                  <Input
                    aria-label="Prazo do pedido"
                    type="date"
                    value={due}
                    onChange={(e) => setDue(e.target.value)}
                    disabled={busy}
                  />
                </Label>
              </div>
              <Label className="block space-y-1">
                <span>Documento solicitado</span>
                <Input
                  aria-label="Documento solicitado"
                  placeholder="Ex. Licença de operação"
                  maxLength={180}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  disabled={busy}
                />
              </Label>
              <Label className="block space-y-1">
                <span>Instruções (opcional)</span>
                <Textarea
                  aria-label="Instruções do pedido"
                  rows={2}
                  placeholder="Informe o que a pessoa deve enviar."
                  maxLength={2000}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  disabled={busy}
                />
              </Label>
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => setExpanded(false)}
                >
                  Cancelar
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !valid}
                  onClick={() => void save()}
                >
                  {busy ? "Criando…" : "Criar pedido individual"}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Users } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { individualProcesses } from "@/lib/process-client-access";
import type { Profile } from "@/hooks/use-data";
import { supabase } from "@/integrations/supabase/client";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Props = {
  value: string[];
  onChange: (ids: string[]) => void | Promise<void>;
  profiles?: Profile[];
  clientId: string | null;
  label: string;
  compact?: boolean;
  className?: string;
};

const normalize = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

export function SubtaskAssigneePicker({
  value,
  onChange,
  profiles = [],
  clientId,
  label,
  compact,
  className,
}: Props) {
  const { user, taskClientIds, permissions } = useAuth();
  const individual = individualProcesses(taskClientIds, permissions);
  const [open, setOpen] = useState(false);
  const [initial, setInitial] = useState<string[]>([]);
  const [selection, setSelection] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const eligible = useQuery({
    queryKey: ["eligible-subtask-assignees", user?.id, clientId || null],
    enabled: open && !individual,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("eligible_subtask_assignees", {
        _client_id: clientId || null,
      });
      if (error?.code === "PGRST202") {
        throw new Error("A seleção de responsáveis aguarda a atualização do banco de dados.");
      }
      if (error) throw new Error("Não foi possível consultar os acessos.");
      return data ?? [];
    },
  });
  if (individual) {
    return (
      <span className={cn("text-xs text-muted-foreground", className)}
        title="A equipe Jacoby gerencia os responsáveis desta etapa.">
        {value.length > 1 ? "Você e outros responsáveis" : "Você"}
      </span>
    );
  }
  const name = (id: string) => {
    const person = profiles.find((p) => p.id === id);
    return person?.full_name || person?.email || "Acesso indisponível";
  };
  const names = value.map(name);
  const allowed = new Set(eligible.data ?? []);
  const options = open
    ? [
        ...new Set([...value, ...profiles.filter((p) => allowed.has(p.id)).map((p) => p.id)]),
      ].filter((id) => normalize(name(id)).includes(normalize(search.trim())))
    : [];
  const unchanged =
    selection.length === value.length && value.every((id) => selection.includes(id));
  async function apply() {
    if (value.length !== initial.length || value.some((id, i) => id !== initial[i])) {
      toast.error("Os responsáveis mudaram. Abra novamente para conferir.");
      setOpen(false);
      return;
    }
    setSaving(true);
    try {
      await onChange(selection);
      setOpen(false);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Não foi possível salvar os responsáveis.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (saving) return;
        if (next) {
          setInitial(value);
          setSelection(value);
          setSearch("");
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          title={names.join(", ") || label}
          aria-label={label + (names.length ? " — " + names.join(", ") : "")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "inline-flex min-w-0 items-center gap-1.5 focus-visible:ring-2 focus-visible:ring-ring",
            compact
              ? "max-w-36 rounded-full border border-primary/20 bg-primary/5 px-2 py-0.5 text-[10px] text-primary hover:bg-primary/15"
              : "h-9 w-full rounded-md border bg-background px-3 text-sm shadow-sm hover:bg-muted",
            className,
          )}
        >
          <Users
            className={compact ? "size-3 shrink-0" : "size-4 shrink-0 text-muted-foreground"}
          />
          <span className="truncate">{names[0] || (compact ? "Atribuir" : "Responsáveis")}</span>
          {names.length > 1 && <span className="shrink-0 font-semibold">+{names.length - 1}</span>}
          {!compact && <ChevronDown className="ml-auto size-4 shrink-0 opacity-50" />}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={10}
        aria-label="Responsáveis da etapa"
        className="z-[100] flex max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-24px)] flex-col gap-2 overflow-y-auto p-3"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold">Responsáveis ({selection.length})</span>
          <button
            type="button"
            disabled={saving || !selection.length}
            className="text-xs text-primary hover:underline disabled:opacity-50"
            onClick={() => setSelection([])}
          >
            Limpar
          </button>
        </div>
        <Input
          placeholder="Buscar por nome"
          aria-label="Buscar responsável"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault();
          }}
        />
        <div
          className="max-h-52 min-h-12 overflow-y-auto overscroll-contain text-sm"
          onWheel={(e) => e.stopPropagation()}
        >
          {eligible.isError ? (
            <p role="alert">
              {eligible.error.message}{" "}
              <button type="button" className="underline" onClick={() => void eligible.refetch()}>
                Tentar novamente
              </button>
            </p>
          ) : eligible.isPending ? (
            <p>Carregando acessos…</p>
          ) : options.length ? (
            options.map((id) => (
              <label
                key={id}
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 hover:bg-muted"
              >
                <input
                  type="checkbox"
                  checked={selection.includes(id)}
                  disabled={saving || (!allowed.has(id) && !selection.includes(id))}
                  onChange={(e) =>
                    setSelection(
                      e.target.checked
                        ? [...selection, id]
                        : selection.filter((other) => other !== id),
                    )
                  }
                  className="size-4 shrink-0 accent-primary"
                />
                <span className="break-words min-w-0">
                  {name(id)}
                  {!allowed.has(id) && (
                    <small className="block text-muted-foreground">Sem acesso atual</small>
                  )}
                </span>
              </label>
            ))
          ) : (
            <p className="text-muted-foreground">
              {search ? "Nenhum nome encontrado." : "Nenhum acesso disponível para esta tarefa."}
            </p>
          )}
        </div>
        <p className="border-t pt-2 text-xs text-muted-foreground">
          O sino avisa apenas quem você adicionar a esta etapa. Você não recebe aviso ao se incluir.
        </p>
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="ghost"
            type="button"
            disabled={saving}
            onClick={() => setOpen(false)}
          >
            Cancelar
          </Button>
          <Button
            size="sm"
            type="button"
            disabled={saving || unchanged || !eligible.isSuccess}
            onClick={apply}
          >
            {saving ? "Salvando…" : "Aplicar"}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

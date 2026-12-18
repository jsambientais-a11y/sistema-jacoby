import { useState } from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { clientSearchText, individualProcesses, type ProcessClientIds } from "@/lib/process-client-access";

type Props = {
  clients: { id: string; name: string; cnpj?: string | null }[];
  ids: ProcessClientIds;
  permissions: string[];
  onChange: (next: ProcessClientIds) => void;
  loading: boolean;
  error: boolean;
};

export function ProcessClientAccess({ clients, ids, permissions, onChange, loading, error }: Props) {
  const [search, setSearch] = useState("");
  const term = clientSearchText(search);
  const visible = clients.filter(
    (c) =>
      clientSearchText(c.name + " " + (c.cnpj || "")).includes(term) ||
      (/^\d+$/.test(term) && c.cnpj?.replace(/\D/g, "").includes(term)),
  );
  const remove = (id: string) => onChange((ids ?? []).filter((item) => item !== id));
  return (
    <fieldset className="min-w-0 space-y-3 rounded-lg border border-primary/25 bg-primary/[0.03] p-3 text-sm">
      <legend className="px-1 font-semibold text-primary">Clientes da Gestão de Processos</legend>
      <label className="flex cursor-pointer items-start gap-2">
        <input
          className="mt-1 accent-primary"
          type="radio"
          name="processScope"
          checked={ids === null}
          onChange={() => {
            setSearch("");
            onChange(null);
          }}
        />
        <span>
          Por participação
          <span className="block text-xs text-muted-foreground">
            Vê os processos que criou ou dos quais participa, sem filtro por cliente.
          </span>
        </span>
      </label>
      <label className="flex cursor-pointer items-start gap-2">
        <input
          className="mt-1 accent-primary"
          type="radio"
          name="processScope"
          checked={ids !== null}
          onChange={() => onChange([])}
        />
        <span>
          Somente clientes selecionados
          <span className="block text-xs text-muted-foreground">
            {individualProcesses(ids, permissions)
              ? "Acesso individual. Vê os cartões de que participa e apenas as subtarefas atribuídas a este acesso. Os avisos são individuais."
              : "Com mais de um cliente ou outras áreas liberadas, o acesso inclui todos os processos dos clientes selecionados."}
          </span>
        </span>
      </label>
      {ids !== null && (
        <div className="space-y-2">
          <div className="relative">
            <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              className="bg-background pl-9"
              type="search"
              aria-label="Pesquisar clientes"
              placeholder="Pesquisar por nome ou CNPJ"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5" aria-live="polite">
            {ids.length === 0 && (
              <span className="text-xs text-muted-foreground">
                Selecione pelo menos um cliente.
              </span>
            )}
            {ids.map((id) => {
              const name = clients.find((c) => c.id === id)?.name ?? "Cliente indisponível";
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => remove(id)}
                  aria-label={"Remover " + name}
                  className="inline-flex max-w-full items-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/20"
                >
                  <span className="truncate">{name}</span>
                  <X className="size-3 shrink-0" />
                </button>
              );
            })}
          </div>
          <div className="max-h-44 overflow-y-auto overscroll-contain rounded-md border bg-background">
            {loading || error || !visible.length ? (
              <p className="p-3 text-xs text-muted-foreground">
                {loading
                  ? "Buscando clientes…"
                  : error
                    ? "Não foi possível carregar os clientes."
                    : "Nenhum cliente encontrado."}
              </p>
            ) : (
              visible.map((c) => (
                <label
                  key={c.id}
                  className="flex cursor-pointer items-center gap-2 border-b px-3 py-2 last:border-0 hover:bg-muted/70"
                >
                  <Checkbox
                    checked={ids.includes(c.id)}
                    onCheckedChange={(checked) =>
                      checked ? onChange([...ids, c.id]) : remove(c.id)
                    }
                  />
                  <span className="min-w-0 break-words">
                    {c.name}
                    {c.cnpj && (
                      <span className="block text-xs text-muted-foreground">{c.cnpj}</span>
                    )}
                  </span>
                </label>
              ))
            )}
          </div>
          {ids.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {ids.length === 1 ? "1 cliente selecionado" : ids.length + " clientes selecionados"}
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}

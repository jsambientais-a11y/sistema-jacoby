// null mantém a visibilidade original por participação. Uma lista vazia nunca significa "todos".
export type ProcessClientIds = string[] | null;

export function readProcessClientIds(value: unknown): ProcessClientIds {
  if (value == null) return null;
  return Array.isArray(value) && value.every((id) => typeof id === "string")
    ? [...new Set<string>(value)]
    : [];
}

export function permitsProcessClient(ids: ProcessClientIds, clientId?: string | null) {
  return ids == null || (!!clientId && ids.includes(clientId));
}

export function onlyProcesses(permissions: string[]) {
  return (
    permissions.includes("tasks") &&
    permissions.every((key) =>
      ["tasks", "billing_lock_finalized", "billing_append_finalized_invoice"].includes(key),
    )
  );
}

// Mirrors public.individual_process_access(). Admin and portal roles have no scoped IDs.
export function individualProcesses(ids: ProcessClientIds, permissions: string[] = []) {
  return ids?.length === 1 && onlyProcesses(permissions);
}

export function clientSearchText(text: string) {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function processAccessAction(
  editing: boolean,
  previouslyScoped: boolean,
  ids: ProcessClientIds,
) {
  if (ids?.length === 0)
    throw new Error("Selecione ao menos um cliente para a Gestão de Processos.");
  // Uma função antiga deve recusar o pedido em vez de criar um acesso sem a restrição.
  if (ids !== null || previouslyScoped) return editing ? "update_scoped" : "create_scoped";
  return editing ? "update" : "create";
}

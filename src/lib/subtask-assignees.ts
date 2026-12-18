type Assignment = {
  assignee_id: string | null;
  assignee_ids?: string[] | null;
};

// A lista para pedidos serve apenas para destacar os acessos individuais.
// Somente a regra de atribuição do servidor permite adicionar uma pessoa.
export function subtaskAssigneeOptions(
  profiles: { id: string; full_name: string | null; email?: string | null }[],
  eligible: string[],
  individual: string[],
  assigned: string[],
  search: string,
) {
  const names = new Map(profiles.map((p) => [p.id, p.full_name?.trim() || p.email]));
  const allowed = new Set(eligible.filter((id) => names.has(id)));
  const personal = new Set(individual);
  const normalize = (text: string) =>
    text
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();
  const term = normalize(search);
  return [...new Set([...allowed, ...assigned])]
    .map((id) => ({
      id,
      name: names.get(id) || "Acesso indisponível",
      allowed: allowed.has(id),
      individual: allowed.has(id) && personal.has(id),
    }))
    .filter((p) => normalize(p.name).includes(term))
    .sort(
      (a, b) =>
        Number(b.individual) - Number(a.individual) ||
        Number(b.allowed) - Number(a.allowed) ||
        a.name.localeCompare(b.name, "pt-BR"),
    );
}

// An empty selection is explicit. Only legacy rows fall back to the single assignee.
export function subtaskAssigneeIds(step: Assignment): string[] {
  return [...new Set(step.assignee_ids ?? (step.assignee_id ? [step.assignee_id] : []))];
}

// Empty rows stay compatible with a server that still only knows assignee_id.
// Never silently reduce a multi-person selection to the first person.
export function newSubtaskAssignment(ids: string[] = []) {
  return ids.length
    ? { assignee_ids: [...new Set(ids)], assignee_id: ids[0] }
    : { assignee_id: null };
}

export function indexSubtaskAssignees(steps: (Assignment & { task_id: string })[]) {
  const tasksByUser = new Map<string, Set<string>>();
  for (const step of steps) {
    for (const id of subtaskAssigneeIds(step)) {
      const tasks = tasksByUser.get(id) ?? new Set<string>();
      tasks.add(step.task_id);
      tasksByUser.set(id, tasks);
    }
  }
  return tasksByUser;
}

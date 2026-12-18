type Assignment = {
  assignee_id: string | null;
  assignee_ids?: string[] | null;
};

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

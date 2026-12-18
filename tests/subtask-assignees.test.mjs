import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

async function sourceModule(path, start) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const code = ts.transpileModule(start ? source.slice(source.indexOf(start)) : source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
}

const { subtaskAssigneeIds, indexSubtaskAssignees, newSubtaskAssignment } = await sourceModule(
  "../src/lib/subtask-assignees.ts",
);
const { applyTaskFilters } = await sourceModule(
  "../src/components/TaskFilters.tsx",
  "export function applyTaskFilters",
);

test("etapas antigas mantêm o primeiro responsável até uma seleção explícita", () => {
  assert.deepEqual(subtaskAssigneeIds({ assignee_id: "ana" }), ["ana"]);
  assert.deepEqual(subtaskAssigneeIds({ assignee_id: "ana", assignee_ids: null }), ["ana"]);
  assert.deepEqual(subtaskAssigneeIds({ assignee_id: "ana", assignee_ids: [] }), []);
  assert.deepEqual(subtaskAssigneeIds({ assignee_id: null }), []);
});

test("a criação preserva os responsáveis de cada etapa sem repetir nomes", () => {
  const first = newSubtaskAssignment(["ana", "bia", "ana"]);
  const second = newSubtaskAssignment(["bia"]);
  assert.deepEqual(first, { assignee_id: "ana", assignee_ids: ["ana", "bia"] });
  assert.deepEqual(subtaskAssigneeIds(second), ["bia"]);
  assert.deepEqual(subtaskAssigneeIds(newSubtaskAssignment()), []);
});

test("Atribuídas a mim e o filtro de responsável incluem participantes secundários uma vez", () => {
  const tasks = [
    { id: "t1", client_id: "x", assignee_id: "c" },
    { id: "t2", client_id: "y", assignee_id: "b" },
    { id: "t3", client_id: "x", assignee_id: null },
  ];
  const byPerson = indexSubtaskAssignees([
    { task_id: "t1", ...newSubtaskAssignment(["a", "b"]) },
    { task_id: "t1", ...newSubtaskAssignment(["b"]) },
    { task_id: "t2", assignee_id: "a", assignee_ids: null },
    { task_id: "t3", ...newSubtaskAssignment([]) },
  ]);
  function find(userId, filters) {
    return applyTaskFilters(tasks, filters, {
      userId,
      subtaskAssigneeTaskIds: byPerson.get(userId),
      subtaskAssigneeTaskIdsByUser: byPerson,
    }).map((t) => t.id);
  }
  assert.deepEqual([...byPerson.get("b")], ["t1"]);
  assert.deepEqual(find("a", { scope: "mine" }), ["t1", "t2"]);
  assert.deepEqual(find("b", { scope: "mine" }), ["t1", "t2"]);
  assert.deepEqual(find("b", { scope: "mine", clients: ["x"] }), ["t1"]);
  assert.deepEqual(find("c", { scope: "mine" }), ["t1"]);
  assert.deepEqual(find("d", { scope: "mine" }), []);
  assert.deepEqual(find("d", { assignee: "b", clients: ["x"] }), ["t1"]);
});

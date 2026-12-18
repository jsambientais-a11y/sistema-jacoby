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

const { subtaskAssigneeIds, indexSubtaskAssignees, newSubtaskAssignment, subtaskAssigneeOptions } = await sourceModule(
  "../src/lib/subtask-assignees.ts",
);
const { applyTaskFilters } = await sourceModule(
  "../src/components/TaskFilters.tsx",
  "export function applyTaskFilters",
);

test("responsáveis individuais da empresa vêm primeiro, sem misturar outra empresa ou o portal", () => {
  const profiles = [
    { id: "equipe", full_name: "Admin" },
    { id: "outra", full_name: "Outra empresa" },
    { id: "b", full_name: "Bruno" },
    { id: "a", full_name: "Ângela" },
  ];
  const ids = ["equipe", "a", "b", "a", "portal"];
  const personal = ["a", "b", "outra", "portal"];
  const options = subtaskAssigneeOptions(profiles, ids, personal, ["b"], "");
  assert.deepEqual(options.map((p) => [p.name, p.individual]), [
    ["Ângela", true], ["Bruno", true], ["Admin", false],
  ]);
  assert.deepEqual(subtaskAssigneeOptions(profiles, ids, personal, [], " ANG ").map((p) => p.id), ["a"]);
  assert.deepEqual(subtaskAssigneeOptions(profiles, ["equipe"], [], [], "").map((p) => p.id), ["equipe"]);
});

test("atualiza os nomes quando um novo acesso é cadastrado e impede reatribuir acesso revogado", () => {
  const before = [{ id: "a", full_name: "Ana" }];
  const after = [...before, { id: "b", full_name: "Bruno" }];
  assert.deepEqual(subtaskAssigneeOptions(before, ["a", "b"], ["a","b"], [], "").map((p) => p.id), ["a"]);
  const result = subtaskAssigneeOptions(after, ["b"], ["a", "b"], ["a"], "");
  assert.deepEqual(result.map((p) => [p.name, p.allowed, p.individual]), [
    ["Bruno", true, true], ["Ana", false, false],
  ]);
});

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

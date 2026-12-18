import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

function load(path, context = {}) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, ...context });
  return exports;
}
const rules = load("../src/lib/process-client-access.ts");
const a = "00000000-0000-4000-8000-000000000001";
const b = "00000000-0000-4000-8000-000000000002";
const userId = "00000000-0000-4000-8000-000000000003";

test("o modo por participação e a seleção explícita não são intercambiáveis", () => {
  assert.equal(rules.processAccessAction(false, false, null), "create");
  assert.equal(rules.processAccessAction(true, false, null), "update");
  assert.equal(rules.processAccessAction(false, false, [a]), "create_scoped");
  assert.equal(rules.processAccessAction(true, true, null), "update_scoped");
  assert.throws(() => rules.processAccessAction(false, false, []), /cliente/);
  assert.equal(rules.onlyProcesses(["tasks", "billing_lock_finalized"]), true);
  assert.equal(rules.onlyProcesses(["tasks", "clients"]), false);
  assert.equal(rules.permitsProcessClient([a], null), false);
  assert.equal(rules.permitsProcessClient([a], b), false);
  assert.equal(rules.permitsProcessClient([a, b], b), true);
  assert.equal(rules.permitsProcessClient(rules.readProcessClientIds([null]), a), false);
  assert.equal(rules.clientSearchText("  AÇÃO "), "acao");
});

// Exercise the actual Edge handler with an isolated Auth/DB adapter. No network.
function harness({ admin = true, schema = true, reject = false } = {}) {
  const calls = [];
  const db = {
    auth: {
      getUser: async () => ({ data: { user: { id: a } } }),
      admin: {
        createUser: async (payload) => {
          calls.push(["create", payload]);
          return { data: { user: { id: userId } } };
        },
        updateUserById: async (id, payload) => {
          calls.push(["enable", id, payload]);
          return {};
        },
        deleteUser: async (id) => {
          calls.push(["cleanup", id]);
          return {};
        },
      },
    },
    from(table) {
      const chain = {
        select() {
          return chain;
        },
        eq() {
          return chain;
        },
        in(_, ids) {
          return {
            data: [...new Set(ids)].filter((id) => id === a || id === b).map((id) => ({ id })),
          };
        },
        limit() {
          return { error: schema ? null : new Error("schema") };
        },
        then(resolve) {
          assert.equal(table, "user_roles");
          resolve({ data: [{ role: admin ? "admin" : "collaborator" }] });
        },
      };
      return chain;
    },
    rpc: async (name, payload) => {
      assert.equal(name, "save_process_access");
      calls.push(["scope", payload]);
      return { error: reject ? new Error("denied") : null };
    },
  };
  const handler = load("../supabase/functions/admin-user-access/index.ts", {
    require: (name) => {
      if (name.startsWith("jsr:")) return {};
      assert.equal(name, "npm:@supabase/supabase-js@2");
      return { createClient: () => db };
    },
    Response,
    crypto,
    Error,
    Deno: { env: { get: () => "mock" } },
  }).default;
  const submit = (changes = {}) =>
    handler.fetch(
      new Request("https://example.invalid", {
        method: "POST",
        headers: { Authorization: "Bearer mock" },
        body: JSON.stringify({
          action: "create_scoped",
          data: {
            fullName: "Pessoa Teste",
            email: "user@example.invalid",
            password: "temporary-test",
            permissions: ["tasks"],
            role: "collaborator",
            taskClientIds: [a, b],
          },
          ...changes,
        }),
      }),
    );
  return { calls, submit };
}

test("cliente selecionado é gravado antes de liberar a senha, sem vínculo de portal", async () => {
  const { calls, submit } = harness();
  assert.equal((await submit()).status, 200);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["create", "scope", "enable"],
  );
  assert.notEqual(calls[0][1].password, "temporary-test");
  assert.ok(calls[0][1].ban_duration);
  assert.deepEqual(calls[1][1].allowed_clients, [a, b]);
  assert.equal(calls[1][1].target, userId);
  assert.equal(calls[2][2].ban_duration, "none");
  assert.equal(calls[2][2].password, "temporary-test");
});

test("sem autoridade, migração ou clientes válidos, não cria conta", async () => {
  for (const [options, status] of [
    [{ admin: false }, 403],
    [{ schema: false }, 503],
  ]) {
    const { calls, submit } = harness(options);
    assert.equal((await submit()).status, status);
    assert.equal(calls.length, 0);
  }
  for (const ids of [[], [a, a], [userId], ["not-uuid"]]) {
    const { calls, submit } = harness();
    assert.equal(
      (
        await submit({
          action: "update_scoped",
          data: { role: "collaborator", permissions: ["tasks"], userId, taskClientIds: ids },
        })
      ).status,
      400,
    );
    assert.equal(calls.length, 0);
  }
});

test("falha na gravação do escopo interrompe a criação sem liberar acesso", async () => {
  const { calls, submit } = harness({ reject: true });
  assert.equal((await submit()).status, 400);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["create", "scope", "cleanup"],
  );
});

test("edição grava permissão e clientes juntos e permite restaurar a participação", async () => {
  const { calls, submit } = harness();
  for (const ids of [[b], null]) {
    const result = await submit({
      action: "update_scoped",
      data: { role: "collaborator", permissions: ["tasks"], userId, taskClientIds: ids },
    });
    assert.equal(result.status, 200);
    assert.deepEqual(calls.at(-1)[1].allowed_clients, ids);
  }
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["scope", "scope"],
  );
});

test("somente um cliente e permissão exclusiva ativam as etapas individuais", () => {
  assert.equal(rules.individualProcesses([a], ["tasks"]), true);
  assert.equal(rules.individualProcesses([a], ["tasks","billing_lock_finalized"]), true);
  assert.equal(rules.individualProcesses([a], ["tasks","clients"]), false);
  assert.equal(rules.individualProcesses([a,b], ["tasks"]), false);
  assert.equal(rules.individualProcesses(null, ["tasks"]), false);
  assert.equal(rules.individualProcesses([], ["tasks"]), false);
});

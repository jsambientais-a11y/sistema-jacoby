import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

function moduleUrl(filename, imports = {}) {
  let source = readFileSync(new URL("../supabase/functions/" + filename, import.meta.url), "utf8");
  for (const [original, replacement] of Object.entries(imports))
    source = source.replace(JSON.stringify(original), () => JSON.stringify(replacement));
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return "data:text/javascript;base64," + Buffer.from(outputText).toString("base64");
}
const message = moduleUrl("send-project-emails/message.ts", {
  "../send-billing-emails/recipients.ts": moduleUrl("send-billing-emails/recipients.ts"),
});
const { projectEmail } = await import(message);
const { dispatch } = await import(
  moduleUrl("send-project-emails/index.ts", { "./message.ts": message })
);

const { insertTaskDraft } = await import(moduleUrl("../../src/lib/project-email-compat.ts"));
const draft = {
  id: "draft-1",
  title: "Conferir licenças",
  created_by: "u1",
  client_portal_visible: false,
  client_document_request: false,
};
const missingColumn = {
  code: "PGRST204",
  message: "Could not find the 'project_email_ready' column of 'tasks' in the schema cache",
};

test("banco atualizado mantém o aviso suspenso até o salvamento completo", async () => {
  const calls = [];
  const result = await insertTaskDraft(draft, async (row) => {
    calls.push(row);
    return { error: null };
  });
  assert.deepEqual(calls, [{ ...draft, project_email_ready: false }]);
  assert.deepEqual(result, { error: null, legacySchema: false });
});

test("banco sem a coluna cria um único rascunho com o mesmo ID e a mesma visibilidade", async () => {
  const calls = [];
  const result = await insertTaskDraft(draft, async (row) => {
    calls.push(row);
    return { error: "project_email_ready" in row ? missingColumn : null };
  });
  assert.deepEqual(calls, [{ ...draft, project_email_ready: false }, draft]);
  assert.deepEqual(result, { error: null, legacySchema: true });
});

test("não repete inclusão por erro de acesso, de rede ou de outro campo ou tabela", async () => {
  for (const error of [
    { code: "42501", message: "permission denied" },
    { code: "", message: "Failed to fetch" },
    {
      ...missingColumn,
      message: missingColumn.message.replace("project_email_ready", "client_id"),
    },
    { ...missingColumn, message: missingColumn.message.replace("'tasks'", "'subtasks'") },
  ]) {
    let count = 0;
    const result = await insertTaskDraft(draft, async () => {
      count++;
      return { error };
    });
    assert.equal(count, 1);
    assert.equal(result.error, error);
  }
});

test("propaga o erro se a inclusão sem a coluna também falhar", async () => {
  const denied = { code: "42501", message: "permission denied" };
  let count = 0;
  const result = await insertTaskDraft(draft, async () => {
    count++;
    return { error: count === 1 ? missingColumn : denied };
  });
  assert.equal(count, 2);
  assert.equal(result.error, denied);
});

const task = {
  id: "t1",
  assignee_id: "p1",
  person: "Equipe A",
  email: "equipe@example.invalid",
  client: "Empresa Exemplo",
  stage: "Análise",
  title: "Conferir licenças",
  due_day: "2026-12-18",
  due_time: "10:30",
  urgency: "today",
  days_late: 0,
};
const late = { ...task, urgency: "late", days_late: 1 };
const notice = { id: "new", attempt: 1, summaryOn: null, items: [task] };
const summary = {
  id: "daily",
  attempt: 1,
  summaryOn: "2026-12-19",
  items: [late, { ...late, id: "t2", days_late: 3, title: "Conferir MTR" }],
};
const copy = "js.ambientais@gmail.com";
const env = {
  PROJECT_EMAIL_CRON_SECRET: "x".repeat(48),
  RESEND_API_KEY: "mock-api",
  SUPABASE_URL: "https://db.invalid",
  SUPABASE_SERVICE_ROLE_KEY: "mock-role",
  BILLING_EMAIL_FROM: "notices@example.invalid",
};
const request = (token = env.PROJECT_EMAIL_CRON_SECRET) =>
  new Request("https://test.invalid", {
    method: "POST",
    headers: { Authorization: "Bearer " + token },
    body: JSON.stringify({ to: "intruso@example.invalid", cc: ["fora@example.invalid"] }),
  });

test("novo processo usa o responsável e a cópia da JS com etapa real, cliente, prazo e link direto", () => {
  const m = projectEmail(notice);
  assert.deepEqual(m.to, [task.email]);
  assert.deepEqual(m.cc, [copy]);
  for (const x of [
    "Equipe A",
    "Empresa Exemplo",
    "Análise",
    "Conferir licenças",
    "18/12/2026 às 10:30",
    "Vence hoje",
    "Gestão de Processos",
    "/tasks/list?task=t1",
  ]) {
    assert.ok(m.html.includes(x));
    assert.ok(m.text.includes(x));
  }
  const escaped = projectEmail({
    ...notice,
    items: [
      {
        ...task,
        title: '<a href="x">Teste</a>\r\ncópia',
        client: "X & Y",
        due_day: null,
        urgency: "no_date",
      },
    ],
  });
  assert.doesNotMatch(escaped.subject, /[\r\n]/);
  assert.ok(escaped.html.includes("&lt;a href="));
  assert.ok(escaped.html.includes("X &amp; Y"));
  assert.ok(escaped.text.includes("Sem prazo"));
});

test("resumo mantém atrasados da mesma pessoa e rejeita misturas ou endereço inválido", () => {
  const m = projectEmail(summary);
  assert.match(m.subject, /2 processos em atraso/);
  assert.match(m.html, /1 dia de atraso/);
  assert.match(m.text, /3 dias de atraso/);
  assert.match(m.text, /Conferir MTR/);
  assert.deepEqual(m.to, [task.email]);
  assert.deepEqual(m.cc, [copy]);
  for (const items of [
    [],
    [late, task],
    [late, { ...late, assignee_id: "p2" }],
    [late, { ...late, email: "outra@example.invalid" }],
    [{ ...late, email: "um@example.invalid,dois@example.invalid" }],
  ]) {
    assert.equal(projectEmail({ ...summary, items }), null);
  }
});
test("Juliana como responsável recebe apenas uma mensagem e o login de gestão não vira destino", () => {
  for (const email of [copy.toUpperCase(), "jacoby@master.com"]) {
    const m = projectEmail({ ...notice, items: [{ ...task, email }] });
    assert.deepEqual(m.to, [copy]);
    assert.deepEqual(m.cc, []);
  }
  assert.equal(projectEmail({ ...notice, items: [{ ...task, email: "outro@master.com" }] }), null);
});
test("somente o agendador autenticado pode ler a fila e disparar mensagens", async () => {
  let called = 0;
  const mock = async () => {
    called++;
    return Response.json([]);
  };
  for (const r of [
    request(""),
    request("y".repeat(48)),
    request(env.SUPABASE_SERVICE_ROLE_KEY),
    new Request("https://test.invalid"),
  ]) {
    assert.ok([401, 405].includes((await dispatch(r, env, mock)).status));
  }
  assert.equal(
    (await dispatch(request(), { ...env, PROJECT_EMAIL_CRON_SECRET: undefined }, mock)).status,
    503,
  );
  assert.equal(called, 0);
});
test("falha do provedor não marca envio, não expõe o erro e mantém chave de repetição", async () => {
  const calls = [],
    receipts = [];
  let round = 0;
  const mock = async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.endsWith("/claim_project_emails"))
      return Response.json(++round === 1 ? [notice, summary] : [{ ...notice, attempt: 2 }]);
    if (url.endsWith("/finish_project_email")) {
      receipts.push(body);
      return Response.json(true);
    }
    assert.equal(url, "https://api.resend.com/emails");
    calls.push({ body, key: options.headers["Idempotency-Key"] });
    if (calls.length === 1) return new Response("privado", { status: 429 });
    return Response.json({ id: "msg" + calls.length });
  };
  const run = async () => (await dispatch(request(), env, mock, async () => {})).json();
  assert.deepEqual(await run(), { sent: 1, failed: 1 });
  assert.deepEqual(await run(), { sent: 1, failed: 0 });
  assert.equal(calls[0].key, calls[2].key);
  assert.notEqual(calls[0].key, calls[1].key);
  assert.equal(receipts[0].delivery_id, null);
  assert.equal(receipts[0].failure, "provider_429");
  assert.equal(receipts[2].delivery_id, "msg3");
  assert.equal(receipts[2].attempt, 2);
  for (const { body } of calls) {
    assert.deepEqual(body.to, [task.email]);
    assert.deepEqual(body.cc, [copy]);
  }
});

const published = {
  id: "doc1",
  recipient_id: "linked1",
  company_id: "business1",
  audience: "process",
  client: "Empresa X",
  email: "member@example.invalid",
  title: "Enviar relatório",
  description:
    "<p>Licença &amp; dados.</p><ol><li>Primeira via</li></ol><img src='invalid'><script>hidden()</script>",
  due_day: "2026-12-16",
  due_time: "16:30",
  urgency: "late",
  days_late: 2,
};
const processJob = {
  audience: "process",
  recipientId: "linked1",
  companyId: "business1",
  id: "publish1",
  attempt: 1,
  summaryOn: null,
  items: [published],
};
test("tarefa publicada e resumo das 8h usam exclusivamente o login autorizado, inclusive no provedor", async () => {
  const daily = {
    ...processJob,
    id: "digest1",
    summaryOn: "2026-12-18",
    items: [
      published,
      {
        ...published,
        id: "doc2",
        title: "Renovação",
        days_late: 0,
        due_day: "2026-12-18",
        due_time: "06:00",
      },
    ],
  };
  const messages = [];
  const mock = async (url, options) => {
    if (url.endsWith("/claim_project_emails")) return Response.json([processJob, daily]);
    if (url.endsWith("/finish_project_email")) return Response.json(true);
    assert.equal(url, "https://api.resend.com/emails");
    messages.push(JSON.parse(options.body));
    return Response.json({ id: "sent" + messages.length });
  };
  const result = await dispatch(request(), env, mock, async () => {});
  assert.deepEqual(await result.json(), { sent: 2, failed: 0 });
  for (const m of messages) {
    assert.deepEqual(m.to, [published.email]);
    assert.equal("cc" in m, false);
    assert.equal("bcc" in m, false);
    assert.doesNotMatch(
      JSON.stringify(m),
      /js\.ambientais|hidden\(\)|<img|<script|intruso|Responsável/,
    );
    for (const x of [
      "Empresa X",
      "Enviar relatório",
      "Primeira via",
      "Aguardando envio",
      "16/12/2026 às 16:30",
      "2 dias de atraso",
      "/tasks/list?task=doc1",
    ]) {
      assert.ok(m.text.includes(x));
      assert.ok(m.html.includes(x));
    }
    assert.ok(m.html.includes("Licença &amp; dados."));
    assert.ok(m.text.includes("Licença & dados."));
  }
  assert.match(messages[0].subject, /Nova tarefa publicada/);
  assert.match(messages[1].subject, /2 processos em atraso/);
  assert.match(messages[1].text, /Renovação/);
  assert.match(messages[1].html, /Atraso de hoje/);
});
test("impede mistura de empresas, destinatários, tipos de acesso ou tarefas no prazo no resumo", () => {
  for (const patch of [
    { company_id: "x" },
    { recipient_id: "x" },
    { email: "other@example.invalid" },
    { audience: "assignee" },
    { urgency: "on_time" },
  ]) {
    assert.equal(
      projectEmail({
        ...processJob,
        summaryOn: "2026-12-18",
        items: [published, { ...published, ...patch }],
      }),
      null,
    );
  }
  assert.equal(projectEmail({ ...processJob, audience: undefined }), null);
  assert.equal(
    projectEmail({ ...processJob, items: [{ ...published, email: "jacoby@master.com" }] }),
    null,
  );
  const m = projectEmail({
    ...processJob,
    items: [{ ...published, description: "&lt;img&gt;", urgency: "on_time", days_late: 0 }],
  });
  assert.match(m.html, /&lt;img&gt;/);
  assert.match(m.text, /No prazo/);
});

const step = {
  id: "task-123",
  subtask_id: "s1",
  audience: "subtask",
  recipient_id: "member-1",
  email: "one@example.invalid",
  client: "Empresa A",
  title: "Conferir <MTR>",
  process_title: "Licença & ajustes",
  due_day: "2026-12-23",
  due_time: null,
  urgency: "on_time",
  days_late: 0,
};
const stepJob = {
  id: "step-job",
  attempt: 1,
  audience: "subtask",
  recipientId: step.recipient_id,
  summaryOn: null,
  items: [step],
};

test("e-mail de subtarefa cita o processo e prazo da etapa sem cópia, comentários ou outra pessoa", async () => {
  const jobs = [
    stepJob,
    {
      ...stepJob,
      id: "separate",
      recipientId: "member-2",
      items: [
        {
          ...step,
          recipient_id: "member-2",
          email: "two@example.invalid",
          subtask_id: "s2",
          title: "Relatório",
          due_day: "2026-12-30",
          description: "detalhe interno",
        },
      ],
    },
  ];
  const sends = [];
  const mock = async (url, options) => {
    if (url.endsWith("/claim_project_emails")) return Response.json(jobs);
    if (url.endsWith("/finish_project_email")) return Response.json(true);
    sends.push(JSON.parse(options.body));
    return Response.json({ id: "mock-" + sends.length });
  };
  const response = await dispatch(request(), env, mock, async () => {});
  assert.deepEqual(await response.json(), { sent: 2, failed: 0 });
  const [first, second] = sends;
  assert.deepEqual(first.to, [step.email]);
  assert.deepEqual(second.to, ["two@example.invalid"]);
  for (const mail of sends) {
    assert.ok(!("cc" in mail) && !("bcc" in mail));
    assert.match(mail.subject, /Nova subtarefa/);
    assert.match(mail.text, /Processo: Licença & ajustes/);
    assert.match(mail.html, /Licença &amp; ajustes/);
    assert.ok(mail.text.includes("/tasks/list?task=task-123"));
    assert.doesNotMatch(JSON.stringify(mail), /detalhe interno|Aguardando envio do documento/);
  }
  assert.match(first.html, /Conferir &lt;MTR&gt;/);
  assert.match(first.text, /23\/12\/2026/);
  assert.doesNotMatch(JSON.stringify(first), /Relatório|two@example/);
  assert.match(second.text, /30\/12\/2026/);
  assert.doesNotMatch(JSON.stringify(second), /MTR|one@example/);
  const assignedToJuliana = projectEmail({
    ...stepJob,
    items: [{ ...step, email: "jacoby@master.com" }],
  });
  assert.deepEqual(assignedToJuliana.to, [copy]);
  assert.ok(!("cc" in assignedToJuliana));
});

test("resumo individual rejeita etapa de outra pessoa, no prazo ou sem vínculo", () => {
  const overdue = { ...step, urgency: "late", days_late: 1 };
  const digest = {
    ...stepJob,
    summaryOn: "2026-12-24",
    items: [overdue, { ...overdue, subtask_id: "s3", title: "Outra etapa" }],
  };
  const mail = projectEmail(digest);
  assert.match(mail.subject, /2 subtarefas em atraso/);
  assert.match(mail.text, /Outra etapa/);
  assert.match(mail.text, /1 dia de atraso/);
  assert.deepEqual(mail.to, [step.email]);
  assert.ok(!("cc" in mail));
  for (const diff of [
    { recipient_id: "member-2" },
    { email: "two@example.invalid" },
    { urgency: "today" },
    { audience: "process" },
    { subtask_id: null },
  ]) {
    assert.equal(projectEmail({ ...digest, items: [overdue, { ...overdue, ...diff }] }), null);
  }
  assert.equal(projectEmail({ ...stepJob, recipientId: "member-2" }), null);
  assert.equal(projectEmail({ ...stepJob, items: [{ ...step, email: "test@master.com" }] }), null);
});

test("somente a etapa escolhida leva o pedido, a descrição e o link direto", () => {
  const item = {
    ...step,
    title: "<p>Conferir a licença</p>",
    description: "Descrição do cartão geral",
    document_request: "Licença & guia\n<arquivo>",
    step_notes: "Somente a via A",
  };
  const message = projectEmail({ ...stepJob, items: [item] });
  assert.deepEqual(message.to, [step.email]);
  assert.ok(!message.cc && !message.bcc);
  assert.match(message.subject, /Documentos solicitados na subtarefa · Conferir a licença/);
  assert.match(message.html, /Licença &amp; guia<br>&lt;arquivo&gt;/);
  assert.match(message.html, /task=task-123&amp;step=s1/);
  assert.match(message.text, /task=task-123&step=s1/);
  assert.match(message.text, /Somente a via A/);
  assert.doesNotMatch(JSON.stringify(message), /Descrição do cartão geral|<p>Conferir a licença/);
  const daily = projectEmail({ ...stepJob, summaryOn:"2026-12-24", items:[{ ...item, urgency:"late",days_late:1 }] });
  assert.match(daily.text, /Licença & guia/);
  assert.match(daily.text, /1 dia de atraso/);
  assert.doesNotMatch(daily.text, /Descrição do cartão geral/);
});

test("um cartão sem etapas usa o status do cartão e o login individual", () => {
  const message = projectEmail({ ...processJob, items:[{ ...published, individual:true,task_stage:"Em análise" }] });
  assert.deepEqual(message.to, [published.email]);
  assert.match(message.text,/Nova tarefa atribuída a você/);
  assert.match(message.text,/Em análise/);
  assert.doesNotMatch(message.text,/Aguardando envio do documento/);
  assert.ok(!message.cc && !message.bcc);
});

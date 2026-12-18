import { BILLING_COPY_EMAIL, billingEmailRecipients } from "../send-billing-emails/recipients.ts";

export type Project = {
  id: string;
  assignee_id: string;
  person: string;
  email: string;
  client: string | null;
  stage: string;
  title: string;
  due_day: string | null;
  due_time: string | null;
  urgency: "no_date" | "late" | "today" | "on_time";
  days_late: number;
};

type PublishedTask = Omit<Project, "person" | "assignee_id" | "stage"> & {
  audience: "process";
  company_id: string;
  recipient_id: string;
  description: string;
  individual?: boolean;
  task_stage?: string | null;
};

type AssignedStep = Omit<Project, "person" | "assignee_id" | "stage"> & {
  audience: "subtask";
  recipient_id: string;
  subtask_id: string;
  process_title: string;
  step_notes?: string;
  document_request?: string | null;
};

export type ProjectJob = {
  id: string;
  attempt: number;
  summaryOn: string | null;
} & (
  | { audience?: "assignee"; items: Project[] }
  | { audience: "process"; companyId: string; recipientId: string; items: PublishedTask[] }
  | { audience: "subtask"; recipientId: string; items: AssignedStep[] }
);

const tasksUrl = "https://gestao.jacobysolucoesambientais.com.br/tasks/list";
const clean = (s: string) => s.replace(/[\r\n\t]+/g, " ").trim();
const html = (s: string) =>
  clean(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const date = (iso: string) => iso.split("-").reverse().join("/");

// Convert editor content to text. Escape it again before writing HTML.
function stepTitle(value: string) {
  return /<(p|div|strong|b|em|ul|ol|h[1-6]|span|br)\b/i.test(value) ? detail(value) : value;
}

function detail(value: string) {
  const entities: Record<string, string> = {
    amp: "&",
    quot: '"',
    apos: "'",
    lt: "<",
    gt: ">",
    nbsp: " ",
  };
  return value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<li\b[^>]*>/gi, "• ")
    .replace(/<br\s*\/?>|<\/(p|li|div|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(amp|quot|apos|lt|gt|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (raw, key: string) => {
      if (!key.startsWith("#")) return entities[key.toLowerCase()] ?? raw;
      const code = Number(key.slice(1).replace(/^x/i, "0x"));
      return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .trim();
}

function deadline(project: Project | PublishedTask | AssignedStep) {
  if (!project.due_day) return "Sem prazo";
  const time = project.due_time ? " às " + project.due_time : "";
  const due = date(project.due_day) + time;
  if (project.urgency === "late") {
    const days = project.days_late;
    return (
      due +
      " · " +
      (days === 0 ? "Atraso de hoje" : days === 1 ? "1 dia de atraso" : days + " dias de atraso")
    );
  }
  return due + (project.urgency === "today" ? " · Vence hoje" : " · No prazo");
}

export function projectEmail(job: ProjectJob) {
  const first = job.items[0];
  const summary = job.summaryOn !== null;
  if (
    !first ||
    (!summary && job.items.length !== 1) ||
    job.items.some((item) => item.email !== first.email || (summary && item.urgency !== "late"))
  )
    return null;

  const linked = job.audience === "process";
  const steps = job.audience === "subtask";
  if (steps) {
    if (
      !job.recipientId ||
      job.items.some(
        (item) =>
          item.audience !== "subtask" ||
          item.recipient_id !== job.recipientId ||
          !item.subtask_id ||
          !item.id ||
          !item.process_title,
      )
    )
      return null;
  } else if (linked) {
    if (
      !job.recipientId ||
      !job.companyId ||
      job.items.some(
        (item) =>
          item.audience !== "process" ||
          item.recipient_id !== job.recipientId ||
          item.company_id !== job.companyId ||
          !item.client,
      )
    )
      return null;
  } else if (
    (job.audience !== undefined && job.audience !== "assignee") ||
    !("assignee_id" in first) ||
    !first.assignee_id ||
    job.items.some((item) => item.assignee_id !== first.assignee_id || "recipient_id" in item)
  ) {
    return null;
  }

  const login = first.email.trim().toLowerCase();
  const recipient = !linked && login === "jacoby@master.com" ? BILLING_COPY_EMAIL : login;
  if (
    !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(recipient) ||
    recipient.endsWith("@master.com")
  )
    return null;
  const context = steps ? "Para" : linked ? "Empresa" : "Responsável";
  const name = steps
    ? recipient
    : linked
      ? clean(first.client || "")
      : "person" in first
        ? clean(first.person)
        : "";
  const count = job.items.length;
  const label = steps
    ? count === 1
      ? "1 subtarefa em atraso"
      : count + " subtarefas em atraso"
    : count === 1
      ? "1 processo em atraso"
      : count + " processos em atraso";
  const requested = steps && "document_request" in first && !!first.document_request;
  const heading = summary
    ? label
    : steps
      ? requested
        ? "Documentos solicitados na subtarefa"
        : "Nova subtarefa atribuída a você"
      : linked
        ? "individual" in first && first.individual
          ? "Nova tarefa atribuída a você"
          : "Nova tarefa publicada"
        : "Novo processo";
  const reference = job.summaryOn ? date(job.summaryOn) : "";
  const subject = clean(
    "[Jacoby] " +
      (summary
        ? label + (steps ? "" : " · " + name) + " · " + reference
        : heading +
          " · " +
          (steps ? stepTitle(first.title) : first.title) +
          (first.client ? " · " + first.client : "")),
  ).slice(0, 210);
  const body: string[] = [];
  const plain = [heading + (summary ? " · " + reference : ""), context + ": " + name];
  for (const project of job.items) {
    const title = clean(steps ? stepTitle(project.title) : project.title) || "Sem título";
    const client = clean(project.client || "") || "Sem cliente vinculado";
    const stage = steps
      ? "Pendente"
      : "stage" in project && !linked
        ? clean(project.stage)
        : "individual" in project && project.individual
          ? clean(project.task_stage || "Pendente")
          : "Aguardando envio do documento";
    const parent = steps && "process_title" in project ? clean(project.process_title) : "";
    const request = steps && "document_request" in project ? project.document_request?.trim() : "";
    const description =
      steps && "step_notes" in project
        ? project.step_notes?.trim() || ""
        : linked && "description" in project
          ? detail(project.description || "")
          : "";
    const due = deadline(project);
    const href =
      tasksUrl +
      "?task=" +
      encodeURIComponent(project.id) +
      (steps && "subtask_id" in project ? "&step=" + encodeURIComponent(project.subtask_id) : "");
    const late = project.urgency === "late";
    plain.push(
      "",
      title,
      ...(parent ? ["Processo: " + parent] : []),
      ...(linked ? [] : ["Cliente: " + client]),
      ...(description ? [description] : []),
      ...(request
        ? [
            "Documentos solicitados: " + request,
            "Envie os arquivos em Documentos na própria subtarefa.",
          ]
        : []),
      "Status: " + stage,
      "Prazo: " + due,
      "Abrir processo: " + href,
    );
    body.push(`<tr><td style="padding:20px 24px;border-top:1px solid #dce7df;overflow-wrap:anywhere">
      <h2 style="font-size:18px;line-height:1.4;margin:0 0 6px;color:#143b29">${html(title)}</h2>
      ${parent ? '<p style="margin:0 0 4px">Processo: ' + html(parent) + "</p>" : ""}
      ${linked ? "" : '<p style="margin:0 0 12px;color:#52675b">' + html(client) + "</p>"}
      ${description ? '<p style="margin:0 0 12px;color:#344f40">' + description.split(/\r?\n/).map(html).join("<br>") + "</p>" : ""}
      ${request ? '<p style="margin:0 0 12px"><strong>Documentos solicitados</strong><br>' + request.split(/\r?\n/).map(html).join("<br>") + "</p>" : ""}
      <p style="margin:0 0 4px">Status &nbsp; <strong>${html(stage)}</strong></p>
      <p style="margin:0 0 16px">Prazo &nbsp; <strong style="color:${late ? "#af321d" : "#19683d"}">${html(due)}</strong></p>
      <a style="display:inline-block;background:#146936;color:white;font-weight:bold;font-size:14px;padding:10px 16px;text-decoration:none;border-radius:7px" href="${html(href)}">${request ? "Abrir pedido de documentos" : "Abrir processo"}</a>
    </td></tr>`);
  }
  const footer =
    "Horário de Brasília. Acesse a Gestão de Processos para conferir a situação atual.";
  return {
    ...(linked || steps ? { to: [recipient] } : billingEmailRecipients(recipient)),
    subject,
    text: [...plain, "", footer].join("\n"),
    html: `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
    <body style="margin:0;background:#f1f5f2;color:#253a2d;font:15px/1.5 Arial,sans-serif">
    <div style="padding:24px 10px">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;margin:auto;background:white;border:1px solid #dce7df;border-radius:12px;overflow:hidden">
      <tr><td style="padding:15px 24px;color:white;background:#17442e"><strong>Jacoby Soluções Ambientais</strong> &nbsp;·&nbsp; Gestão de Processos</td></tr>
      <tr><td style="padding:20px 24px">
        ${summary ? '<div style="color:#596c61;font-size:13px">Resumo diário · ' + html(reference) + "</div>" : ""}
        <h1 style="font-size:23px;color:${summary ? "#a63217" : "#17442e"};margin:0 0 6px">${heading}</h1>
        ${context} &nbsp; <strong>${html(name)}</strong>
      </td></tr>
      ${body.join("")}
      <tr><td style="border-top:1px solid #dce7df;padding:16px 24px;color:#53665b;font-size:12px">${footer}</td></tr>
    </table></div></body></html>`,
  };
}

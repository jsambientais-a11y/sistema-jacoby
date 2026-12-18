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

export type ProjectJob = {
  id: string;
  attempt: number;
  summaryOn: string | null;
  items: Project[];
};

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

function deadline(project: Project) {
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
    job.items.some(
      (item) =>
        item.assignee_id !== first.assignee_id ||
        item.email !== first.email ||
        (summary && item.urgency !== "late"),
    )
  )
    return null;

  // The master login is an alias. Use Juliana's existing billing mailbox, once.
  const login = first.email.trim().toLowerCase();
  const recipient = login === "jacoby@master.com" ? BILLING_COPY_EMAIL : login;
  if (
    !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(recipient) ||
    recipient.endsWith("@master.com")
  )
    return null;
  const count = job.items.length;
  const label = count === 1 ? "1 processo em atraso" : count + " processos em atraso";
  const heading = summary ? label : "Novo processo";
  const reference = job.summaryOn ? date(job.summaryOn) : "";
  const subject = clean(
    "[Jacoby] " +
      (summary
        ? label + " · " + first.person + " · " + reference
        : "Novo processo · " + first.title + (first.client ? " · " + first.client : "")),
  ).slice(0, 210);
  const body: string[] = [];
  const plain = [
    heading + (summary ? " · " + reference : ""),
    "Responsável: " + clean(first.person),
  ];
  for (const project of job.items) {
    const title = clean(project.title) || "Sem título";
    const client = clean(project.client || "") || "Sem cliente vinculado";
    const stage = clean(project.stage);
    const due = deadline(project);
    const href = tasksUrl + "?task=" + encodeURIComponent(project.id);
    const late = project.urgency === "late";
    plain.push(
      "",
      title,
      "Cliente: " + client,
      "Status: " + stage,
      "Prazo: " + due,
      "Abrir processo: " + href,
    );
    body.push(`<tr><td style="padding:20px 24px;border-top:1px solid #dce7df;overflow-wrap:anywhere">
      <h2 style="font-size:18px;line-height:1.4;margin:0 0 6px;color:#143b29">${html(title)}</h2>
      <p style="margin:0 0 12px;color:#52675b">${html(client)}</p>
      <p style="margin:0 0 4px">Status &nbsp; <strong>${html(stage)}</strong></p>
      <p style="margin:0 0 16px">Prazo &nbsp; <strong style="color:${late ? "#af321d" : "#19683d"}">${html(due)}</strong></p>
      <a style="display:inline-block;background:#146936;color:white;font-weight:bold;font-size:14px;padding:10px 16px;text-decoration:none;border-radius:7px" href="${href}">Abrir processo</a>
    </td></tr>`);
  }
  const footer = "Horário de Brasília. Acesse a Gestão de Processos para conferir a situação atual.";
  return {
    ...billingEmailRecipients(recipient),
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
        Responsável &nbsp; <strong>${html(first.person)}</strong>
      </td></tr>
      ${body.join("")}
      <tr><td style="border-top:1px solid #dce7df;padding:16px 24px;color:#53665b;font-size:12px">${footer}</td></tr>
    </table></div></body></html>`,
  };
}

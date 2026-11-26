import { jsPDF } from "jspdf";
import type { BulletinReceivables } from "./billing-receivable-groups";

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const date = (value: string) => value.split("-").reverse().join("/");
const status = {
  overdue: "Vencido",
  due_soon: "Vence em breve",
  upcoming: "A receber",
  no_date: "Sem previsão",
  received: "Recebido",
};

export function createBilledReceivablesPdf(groups: BulletinReceivables[], filters: string[]) {
  const doc = new jsPDF({ orientation: "landscape", format: "a4", compress: true });
  const left = 13;
  const right = 284;
  const columns = [
    { label: "BM", x: left + 2, width: 20 },
    { label: "Cliente / filial ou pátio", x: 35, width: 72 },
    { label: "Quem fatura", x: 111, width: 43 },
    { label: "Datas", x: 158, width: 52 },
    { label: "Situação", x: 214, width: 39 },
    { label: "Total do recorte", x: right - 2, width: 28, right: true },
  ];
  const generated = new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());
  const total = groups.reduce((sum, group) => sum + Math.round(group.total * 100), 0) / 100;
  const text = (
    value: string | string[],
    x: number,
    y: number,
    size: number,
    bold = false,
    rightAlign = false,
  ) => {
    doc.setFont("helvetica", bold ? "bold" : "normal").setFontSize(size);
    doc.text(value, x, y, { align: rightAlign ? "right" : "left", lineHeightFactor: 1.25 });
  };
  const wrap = (value: string, width: number, size = 9) => {
    doc.setFont("helvetica", "normal").setFontSize(size);
    return doc.splitTextToSize(value, width) as string[];
  };
  const tableHeader = (y: number) => {
    doc.setFillColor(230, 240, 232).rect(left, y, right - left, 8, "F");
    doc.setTextColor(27, 76, 49);
    for (const col of columns) text(col.label, col.x, y + 5, 8, true, col.right);
    return y + 8;
  };
  const header = () => {
    doc.setFillColor(26, 80, 51).rect(0, 0, 297, 30, "F");
    doc.setTextColor(255, 255, 255);
    text("JACOBY SOLUÇÕES AMBIENTAIS", left, 11, 9, true);
    text("Resumo do Faturado", left, 22, 20, true);
    text(`Gerado em ${generated}`, right, 21, 8, false, true);
  };
  header();
  doc.setTextColor(32, 56, 43);
  text(`${groups.length} BM(s)  |  Total do recorte: ${money.format(total)}`, left, 39, 12, true);
  let y = 46;
  for (const line of wrap(filters.join("  |  "), right - left, 8)) {
    text(line, left, y, 8);
    y += 4;
  }
  text(
    "Uma linha por BM. Valores e datas consideram os lançamentos correspondentes aos filtros.",
    left,
    y + 1,
    8,
  );
  y = tableHeader(y + 5);
  for (const [index, group] of groups.entries()) {
    const issuers = [
      ...new Set(group.rows.map((row) => (row.entry.companyId ? row.entry.company : "Jacoby"))),
    ];
    const expected = [
      ...new Set(group.rows.flatMap((row) => (row.expectedOn ? [row.expectedOn] : []))),
    ].sort();
    const values = [
      group.bulletin,
      `${group.client}\n${group.branch}`,
      issuers.join(" / "),
      [
        expected.length ? `Previsão: ${expected.map(date).join(", ")}` : "Sem previsão",
        group.receivedDates.length ? `Recebido: ${group.receivedDates.map(date).join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      [
        group.partiallyReceived ? "Recebido parcialmente" : status[group.status],
        group.confirmed ? "" : "Valor provisório",
      ]
        .filter(Boolean)
        .join("\n"),
      money.format(group.total),
    ];
    const lines = values.map((value, i) => wrap(value, columns[i].width, 8));
    const lineCount = Math.max(...lines.map((cell) => cell.length));
    for (let offset = 0; offset < lineCount;) {
      const maxLines = Math.floor((194 - y - 4) / 3.55);
      if (maxLines < 1 || (!offset && lineCount > maxLines && lineCount <= 39)) {
        doc.addPage();
        header();
        y = tableHeader(35);
        continue;
      }
      const count = Math.min(lineCount - offset, maxLines);
      const height = Math.max(9, count * 3.55 + 4);
      if (index % 2 === 0) doc.setFillColor(246, 249, 246).rect(left, y, right - left, height, "F");
      doc.setTextColor(32, 56, 43);
      lines.forEach((cell, i) => {
        const section = cell.slice(offset, offset + count);
        if (section.length)
          text(section, columns[i].x, y + 5, 8, i === 0 || i === 5, columns[i].right);
      });
      y += height;
      offset += count;
    }
  }
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page).setDrawColor(212, 225, 216).line(left, 198, right, 198);
    doc.setTextColor(79, 107, 90);
    text("Jacoby Soluções Ambientais", left, 203, 8);
    text(`Página ${page} de ${pages}`, right, 203, 8, false, true);
  }
  return doc;
}

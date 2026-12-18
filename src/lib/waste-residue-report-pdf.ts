import { jsPDF } from "jspdf";
import {
  reportDate,
  reportCategories,
  categoryHasWeight,
  reportPdfModes,
  type ReportPdfMode,
  reportScopeNote,
  reportMoney,
  reportWeight,
  type WasteResidueReport,
} from "./waste-residue-report";

type Options = {
  clientName: string;
  report: WasteResidueReport;
  logo?: Uint8Array;
  generatedAt?: Date;
  mode?: ReportPdfMode;
  sample?: boolean;
};
const C = {
  green: [28, 79, 53],
  accent: [64, 134, 83],
  ink: [39, 56, 46],
  muted: [102, 119, 109],
  light: [241, 247, 241],
  line: [219, 230, 220],
  white: [255, 255, 255],
} as const;
export function createWasteResidueReportPdf({
  clientName,
  report,
  logo,
  generatedAt = new Date(),
  mode = "both",
  sample = false,
}: Options) {
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  const left = 16,
    right = 194,
    width = 178,
    bottom = 274;
  let y = 0;
  const color = (name: keyof typeof C) => doc.setTextColor(C[name][0], C[name][1], C[name][2]);
  const fill = (name: keyof typeof C) => doc.setFillColor(C[name][0], C[name][1], C[name][2]);
  const text = (
    value: string,
    x: number,
    at: number,
    size = 9,
    bold = false,
    align: "left" | "right" | "center" = "left",
  ) => {
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(size);
    doc.text(value, x, at, { align });
  };
  const lines = (value: string, maxWidth: number, size = 9) => {
    doc.setFontSize(size);
    return doc.splitTextToSize(value, maxWidth) as string[];
  };
  const generatedLabel = new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(generatedAt);
  function brand(compact = false) {
    fill("white");
    doc.rect(0, 0, 210, 297, "F");
    if (logo) {
      const image = doc.getImageProperties(logo);
      const scale = Math.min(43 / image.width, (compact ? 17 : 23) / image.height);
      doc.addImage(logo, "PNG", left, compact ? 9 : 12, image.width * scale, image.height * scale);
    } else {
      color("green");
      text("Jacoby Soluções", left, 20, 14, true);
    }
    color("muted");
    text("PORTAL DO CLIENTE", right, compact ? 14 : 18, 8, true, "right");
    text(
      sample ? "PRÉVIA - DADOS FICTÍCIOS" : "GESTÃO AMBIENTAL",
      right,
      compact ? 20 : 25,
      7,
      false,
      "right",
    );
    doc.setDrawColor(...C.accent);
    doc.setLineWidth(0.7);
    doc.line(left, compact ? 30 : 42, right, compact ? 30 : 42);
    y = compact ? 40 : 52;
  }
  function newPage(title: string, subtitle: string) {
    doc.addPage();
    brand(true);
    color("green");
    text(title, left, y, 16, true);
    y += 7;
    color("muted");
    const wrapped = lines(subtitle, width, 8);
    doc.text(wrapped, left, y);
    y += wrapped.length * 4 + 7;
  }
  function section(title: string, subtitle?: string) {
    color("green");
    text(title, left, y, 12, true);
    y += 6;
    if (subtitle) {
      color("muted");
      const wrapped = lines(subtitle, width, 8);
      doc.text(wrapped, left, y);
      y += wrapped.length * 4 + 3;
    }
  }
  const all = report.category === "all";
  const onlyCharges = !categoryHasWeight(report.category);
  if (mode === "weight" && (onlyCharges || !report.rows.length)) {
    throw new Error("Não há movimentações para exportar em kg.");
  }
  const showCosts = mode !== "weight";
  const showWeight = mode !== "values" && !onlyCharges;
  const content = reportPdfModes[onlyCharges ? "values" : mode];
  const groups = showCosts ? report.summary : report.summary.filter((item) => item.count > 0);
  const context = [
    clientName,
    report.period,
    report.categoryLabel,
    content,
    report.branchLabel,
    report.category === "services" ? "" : report.residueLabel,
  ]
    .filter(Boolean)
    .join("  |  ");
  const money = (
    value: number | undefined,
    x: number,
    at: number,
    bold = false,
    partial = false,
    max = 24,
    size = 8,
  ) => {
    const label = reportMoney(value) + (partial && value != null ? "*" : "");
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(size);
    text(label, x, at, Math.min(size, (size * max) / doc.getTextWidth(label)), bold, "right");
  };
  function heading() {
    fill("green");
    doc.roundedRect(left, y, width, 9, 1.5, 1.5, "F");
    color("white");
  }
  const summaryWidth = !showCosts ? 92 : !showWeight ? (all ? 55 : 111) : all ? 25 : 68;
  const countX = !showCosts ? 127 : !showWeight ? (all ? 86 : 152) : all ? 51 : 97;
  const kgX = !showCosts ? 165 : all ? 72 : 126;
  const shareX = !showCosts ? 191 : all ? 86 : 149;
  function summaryHeader() {
    heading();
    text("RESÍDUO", left + 3, y + 5.8, 8, true);
    text("REG.", countX, y + 5.8, 7, true, "right");
    if (showWeight) {
      text("PESO (kg)", kgX, y + 5.8, 7, true, "right");
      text("% PESO", shareX, y + 5.8, 7, true, "right");
    }
    if (showCosts && all) {
      text("LOCAÇÃO", 112, y + 5.8, 7, true, "right");
      text("TROCA", 138, y + 5.8, 7, true, "right");
      text("TRATAMENTO", 164, y + 5.8, 7, true, "right");
    }
    if (showCosts) text("TOTAL", 191, y + 5.8, 7, true, "right");
    y += 9;
  }
  function totalsBar() {
    fill("green");
    doc.roundedRect(left, y, width, 17, 1.5, 1.5, "F");
    color("white");
    const value = report.totals.value;
    if (all) {
      (["rental", "exchange", "treatment", "services"] as const).forEach((key, i) => {
        const x = left + 31 + i * 34;
        text(reportCategories[key].toLocaleUpperCase("pt-BR"), x, y + 6, 7, true, "right");
        money(value?.[key], x, y + 12.5, false, false, 31, 9);
      });
    } else {
      text(report.categoryLabel.toLocaleUpperCase("pt-BR"), left + 4, y + 6, 8, true);
      text(
        String(report.rows.length + report.chargeRows.length) + " registro(s)",
        left + 4,
        y + 12.5,
        8,
      );
    }
    text(report.totals.missing ? "SUBTOTAL" : "TOTAL", 191, y + 6, 7, true, "right");
    money(value?.total, 191, y + 12.5, true, false, 36, 10);
    y += 22;
    if (report.totals.missing) {
      color("muted");
      text(
        "Registros sem valor publicado (" +
          report.totals.missing +
          ") ficam fora da soma em reais." +
          (showWeight ? " O peso é mantido." : "") +
          " * Valor parcial.",
        left,
        y,
        7.5,
      );
      y += 6;
    }
  }
  brand();
  color("green");
  text(
    onlyCharges
      ? report.categoryLabel + " por boletim"
      : all
        ? "Gestão de resíduos"
        : report.categoryLabel + (showCosts ? " por resíduo" : " em kg"),
    left,
    y,
    25,
    true,
  );
  y += 10;
  color("ink");
  const clientLines = lines(clientName, width, 12);
  doc.setFont("helvetica", "bold");
  doc.text(clientLines, left, y);
  y += clientLines.length * 5.5 + 4;
  color("muted");
  text([report.period, report.categoryLabel, content].join("   |   "), left, y, 10);
  y += 8;
  const filterLines = lines(
    report.category === "services"
      ? "Filial/pátio: " + report.branchLabel
      : `Filial/pátio: ${report.branchLabel}   |   Resíduo: ${report.residueLabel}`,
    width - 8,
    8,
  );
  fill("light");
  doc.roundedRect(left, y, width, filterLines.length * 4 + 8, 2, 2, "F");
  color("ink");
  doc.text(filterLines, left + 4, y + 6);
  y += filterLines.length * 4 + 13;
  if (showWeight) {
    const metrics = [
      { label: "PESO MOVIMENTADO", value: `${reportWeight(report.totalKg)} kg` },
      { label: "MOVIMENTAÇÕES", value: String(report.rows.length) },
      {
        label: "RESÍDUOS MOVIMENTADOS",
        value: String(report.summary.filter((item) => item.count > 0).length),
      },
    ];
    metrics.forEach((metric, i) => {
      const x = left + i * 61;
      fill("light");
      doc.roundedRect(x, y, 56, 23, 2, 2, "F");
      color("muted");
      text(metric.label, x + 4, y + 7, 7, true);
      color("green");
      text(metric.value, x + 4, y + 17, metric.value.length > 16 ? 12 : 16, true);
    });
    y += 30;
  }
  if (showCosts) {
    const note =
      !showWeight && report.category === "treatment"
        ? "Custos de tratamento pela data da movimentação."
        : reportScopeNote(report);
    section("Valores publicados", note);
    totalsBar();
  }
  if (!onlyCharges && groups.length) {
    section("Distribuição por resíduo");
    summaryHeader();
    for (const [index, item] of groups.entries()) {
      doc.setFont("helvetica", "normal");
      const label = lines(item.name, summaryWidth, 8);
      const rowHeight = Math.max(10, label.length * 4 + 6);
      if (y + rowHeight > bottom - 20) {
        newPage("Distribuição por resíduo", context);
        summaryHeader();
      }
      if (index % 2 === 0) {
        fill("light");
        doc.rect(left, y, width, rowHeight, "F");
      }
      color("ink");
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.text(label, left + 3, y + 5);
      text(String(item.count), countX, y + 5, 8, false, "right");
      if (showWeight) {
        text(reportWeight(item.kg), kgX, y + 5, 8, true, "right");
        text(`${reportWeight(item.percentage)}%`, shareX, y + 5, 7, false, "right");
      }
      if (showCosts && all) {
        money(item.value?.rental, 112, y + 5);
        money(item.value?.exchange, 138, y + 5);
        money(item.value?.treatment, 164, y + 5);
      }
      if (showCosts) money(item.value?.total, 191, y + 5, true, !!item.missing);
      if (showWeight && item.percentage > 0) {
        fill("line");
        doc.roundedRect(left + 3, y + rowHeight - 3.5, summaryWidth, 1.3, 0.6, 0.6, "F");
        fill("accent");
        doc.roundedRect(
          left + 3,
          y + rowHeight - 3.5,
          Math.max(0.8, (summaryWidth * item.percentage) / 100),
          1.3,
          0.6,
          0.6,
          "F",
        );
      }
      y += rowHeight;
    }
  }
  if (showWeight && report.rows.length) {
    if (y + 56 > bottom) newPage("Evolução do período", context);
    else y += 5;
    section("Evolução mensal do peso (kg)");
    y += 3;
    const chartTop = y,
      chartHeight = 24,
      chartWidth = width - 8,
      slot = chartWidth / report.monthly.length;
    const maximum = Math.max(...report.monthly.map((item) => item.kg), 1);
    doc.setDrawColor(...C.line);
    doc.setLineWidth(0.3);
    doc.line(left + 4, chartTop + chartHeight, right - 4, chartTop + chartHeight);
    report.monthly.forEach((item, index) => {
      const x = left + 4 + index * slot,
        barWidth = Math.min(22, slot * 0.48),
        height = (chartHeight * Math.max(0, item.kg)) / maximum;
      if (height > 0) {
        fill("accent");
        doc.roundedRect(
          x + (slot - barWidth) / 2,
          chartTop + chartHeight - height,
          barWidth,
          height,
          1,
          1,
          "F",
        );
      }
      color("muted");
      text(item.name, x + slot / 2, chartTop + chartHeight + 5, 7, false, "center");
      if (item.kg !== 0) {
        color("ink");
        text(
          reportWeight(item.kg),
          x + slot / 2,
          chartTop + chartHeight - height - 2,
          report.monthly.length > 1 ? 6 : 8,
          false,
          "center",
        );
      }
    });
    y = chartTop + chartHeight + 12;
    color("muted");
    const note = lines(
      "Variações de madeira aparecem como MADEIRA. O detalhamento mantém os registros sem resíduo identificado.",
      width,
      7.5,
    );
    doc.text(note, left, y);
    y += note.length * 3.5 + 13;
  }
  function detailTable(
    title: string,
    columns: string[],
    starts: number[],
    widths: number[],
    records: { cells: string[]; prices: (number | undefined)[] }[],
  ) {
    if (!records.length) return;
    function header() {
      heading();
      columns.forEach((label, i) =>
        text(label, starts[i], y + 5.8, 7, true, i >= widths.length ? "right" : "left"),
      );
      y += 9;
    }
    if (y > bottom - 49) newPage(title, context);
    else {
      y += 4;
      section(title);
    }
    header();
    for (const [index, row] of records.entries()) {
      doc.setFont("helvetica", "normal");
      const wrapped = row.cells.map((cell, i) => lines(cell, widths[i], 7.5));
      const height = Math.max(showWeight ? 10 : 9, ...wrapped.map((cell) => cell.length * 3.7 + 5));
      if (y + height > bottom) {
        newPage(title, context);
        header();
      }
      if (index % 2 === 0) {
        fill("light");
        doc.rect(left, y, width, height, "F");
      }
      color("ink");
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      wrapped.forEach((cell, i) => doc.text(cell, starts[i], y + 5, { lineHeightFactor: 1.3 }));
      row.prices.forEach((amount, i) =>
        money(amount, starts[widths.length + i], y + 5, i === row.prices.length - 1),
      );
      y += height;
    }
    y += 5;
  }
  if (showCosts)
    detailTable(
      onlyCharges ? "Detalhamento por BM" : "Locações e serviços por BM",
      ["MÊS", "BOLETIM", "CATEGORIA", "RESÍDUO / SERVIÇO", "FILIAL / PÁTIO", "QTD.", "VALOR"],
      [19, 35, 54, 75, 111, 154, 191],
      [14, 17, 19, 34, 41, 11],
      report.chargeRows.map((row) => ({
        cells: [
          row.date.slice(5, 7) + "/" + row.date.slice(0, 4),
          row.bulletin,
          reportCategories[row.kind],
          row.name,
          row.branch,
          row.quantity == null ? "—" : reportWeight(Number(row.quantity)),
        ],
        prices: [row.value?.total],
      })),
    );
  // Each layout allocates the entire printable width to the selected columns.
  const layout = !showCosts
    ? { starts: [19, 43, 89, 146, 170], widths: [21, 44, 55, 22, 21] }
    : !showWeight
      ? all
        ? { starts: [19, 38, 70, 103, 138, 164, 191], widths: [17, 30, 31, 12] }
        : { starts: [19, 43, 90, 145, 191], widths: [21, 45, 53, 20] }
      : all
        ? { starts: [19, 36, 61, 89, 103, 138, 164, 191], widths: [16, 23, 26, 12, 15] }
        : { starts: [19, 40, 81, 125, 145, 191], widths: [19, 39, 42, 18, 21] };
  detailTable(
    "Movimentações do período",
    [
      "DATA",
      "RESÍDUO",
      "FILIAL / PÁTIO",
      "OS",
      ...(showWeight ? ["PESO (kg)"] : []),
      ...(showCosts && all ? ["TROCA", "TRATAMENTO"] : []),
      ...(showCosts ? ["TOTAL"] : []),
    ],
    layout.starts,
    layout.widths,
    report.rows.map((row) => ({
      cells: [
        reportDate(row.date),
        row.residue,
        row.branch,
        row.serviceOrder,
        ...(showWeight ? [reportWeight(row.kg)] : []),
      ],
      prices: !showCosts
        ? []
        : all
          ? [row.value?.exchange, row.value?.treatment, row.value?.total]
          : [row.value?.total],
    })),
  );
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.setDrawColor(...C.line);
    doc.setLineWidth(0.3);
    doc.line(left, 281, right, 281);
    color("muted");
    text(
      sample ? "PRÉVIA VISUAL - DADOS FICTÍCIOS" : "Jacoby Soluções Ambientais | Portal do Cliente",
      left,
      286,
      7,
    );
    text(`Emitido em ${generatedLabel} (Brasília)`, left, 290, 6.5);
    text(`${page} / ${pages}`, right, 287, 8, false, "right");
  }
  doc.setProperties({
    title: `Relatório de ${onlyCharges ? report.categoryLabel : "resíduos"} - ${clientName}`,
    author: "Jacoby Soluções Ambientais",
    subject: `${report.period} | ${report.branchLabel} | ${report.residueLabel}`,
    creator: "Portal do Cliente - Jacoby",
  });
  const slugify = (value: string) =>
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase()
      .slice(0, 70);
  const slug = [
    all ? "" : slugify(report.categoryLabel),
    slugify(content),
    slugify(clientName) || "cliente",
  ]
    .filter(Boolean)
    .join("-");
  return {
    doc,
    fileName: `relatorio-residuos-${slug}-${report.filters.year}${report.filters.month === "todos" ? "" : `-${report.filters.month}`}.pdf`,
  };
}

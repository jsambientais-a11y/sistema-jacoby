type Numeric = number | string;
type Rates = { treatment_rate: Numeric; exchange_rate: Numeric };
export type PublishedMovement = Rates & { id: string; removed_quantity: Numeric };
export type PublishedRate = Rates & {
  report_id: string;
  waste_residue_id: string | null;
  excluded: boolean;
};
export const reportCategories = {
  all: "Todas as categorias",
  rental: "Locação",
  exchange: "Troca",
  treatment: "Tratamento",
  services: "Serviços",
} as const;
export type ReportCategory = keyof typeof reportCategories;
export const reportPdfModes = {
  weight: "Somente kg",
  values: "Somente valores",
  both: "Kg e valores",
} as const;
export type ReportPdfMode = keyof typeof reportPdfModes;

export function categoryHasWeight(category: ReportCategory) {
  return category !== "rental" && category !== "services";
}

type BillingLine = {
  id: string;
  period_start: string;
  bulletin_number: Numeric | null;
  branch_id: string | null;
  branch_name: string | null;
  quantity: Numeric;
};
export type PublishedCharge = BillingLine &
  (
    | {
        kind: "rental";
        waste_residue_id: string | null;
        residue_name: string | null;
        monthly_rental_rate: Numeric;
      }
    | { kind: "services"; amount: Numeric; service_name: string | null }
  );
type MovementSource = {
  id: string;
  report_id?: string | null;
  removed_quantity?: Numeric;
  waste_residue_id?: string | null;
  weight_kg: Numeric;
};
export type WasteReportMovement = MovementSource & {
  occurred_on: string;
  branch_id: string | null;
  waste_residue_id: string | null;
  service_order?: string | null;
  operation_type?: string;
};
export type WasteReportFilters = {
  year: string;
  month: string;
  branch: string;
  residue: string;
  category?: ReportCategory;
};
export type WasteReportRow = {
  id: string;
  date: string;
  branch: string;
  residue: string;
  serviceOrder: string;
  kg: number;
  value: MovementValue | null;
};

// Join before grouping display labels (e.g. MADEIRA 1 and MADEIRA 2 may have different rates).
export function indexPublishedRates(
  movements: PublishedMovement[],
  rates: PublishedRate[],
  charges: PublishedCharge[] = [],
) {
  const byMovement = new Map(movements.map((move) => [move.id, move]));
  const byReport = new Map<string, PublishedRate>();
  for (const rate of rates) {
    if (!rate.excluded && rate.waste_residue_id)
      byReport.set(rate.report_id + ":" + rate.waste_residue_id, rate);
  }
  // A placement / service belongs to its BM, never to each of its movements.
  const unique = new Map(charges.map((line) => [line.kind + ":" + line.id, line]));
  return { byMovement, byReport, charges: [...unique.values()] };
}
type PublishedRates = ReturnType<typeof indexPublishedRates>;
type MovementValue = Partial<Record<Exclude<ReportCategory, "all">, number>> & { total: number };
export function matchesMovementCategory(
  move: MovementSource,
  category: ReportCategory,
  rates?: PublishedRates,
) {
  if (category === "all") return true;
  if (category === "treatment") return Number(move.weight_kg) > 0;
  if (category !== "exchange") return false;
  return (
    Number(
      ("report_id" in move ? undefined : rates?.byMovement.get(move.id)?.removed_quantity) ??
        move.removed_quantity,
    ) > 0
  );
}
const validNumber = (n: unknown) =>
  (typeof n === "number" || (typeof n === "string" && n.trim() !== "")) &&
  Number.isFinite(Number(n));
// Integer cents per charge keep the sum of visible lines equal to the displayed totals.
function cents(quantity: Numeric, rate: Numeric) {
  const amount = Number(quantity) * Number(rate) * 100;
  return Math.round(amount + Number.EPSILON * Math.abs(amount));
}
export function movementValue(
  move: MovementSource,
  rates?: PublishedRates,
  category: ReportCategory = "all",
): MovementValue | null {
  const history = "report_id" in move;
  const published = history ? undefined : rates?.byMovement.get(move.id);
  const rate = history
    ? rates?.byReport.get(move.report_id + ":" + move.waste_residue_id)
    : published;
  // The chart RPC omits quantities. Use the published BM's quantity, never its UI placeholder.
  const removed = history ? move.removed_quantity : published?.removed_quantity;
  if (!rate) return null;
  const value: MovementValue = { total: 0 };
  if (category === "all" || category === "treatment") {
    if (![move.weight_kg, rate.treatment_rate].every(validNumber)) return null;
    value.treatment = cents(move.weight_kg, rate.treatment_rate);
    value.total += value.treatment;
  }
  if (category === "all" || category === "exchange") {
    if (removed == null || ![removed, rate.exchange_rate].every(validNumber)) return null;
    value.exchange = cents(removed, rate.exchange_rate);
    value.total += value.exchange;
  }
  return value;
}
const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
export const reportMoney = (value?: number | null) =>
  value == null ? "—" : brl.format(value / 100).replace(/\u00a0/g, " ");
const emptyTotals = () => ({ value: null as MovementValue | null, missing: 0 });
function addValue(dest: ReturnType<typeof emptyTotals>, value: MovementValue | null) {
  if (!value) {
    dest.missing++;
    return;
  }
  dest.value ??= { total: 0 };
  for (const key of ["rental", "exchange", "treatment", "services"] as const) {
    if (value[key] != null) dest.value[key] = (dest.value[key] ?? 0) + value[key];
  }
  dest.value.total += value.total;
}
export const normalizeReportResidue = (name: string) => {
  const clean = name.trim().replace(/\s+/g, " ").toLocaleUpperCase("pt-BR");
  return clean.startsWith("MADEIRA") ? "MADEIRA" : clean || "SEM RESÍDUO INFORMADO";
};
export const reportWeight = (kg: number) =>
  new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(kg);
export const reportDate = (date: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.split("-").reverse().join("/") : "Não informada";
export function buildWasteResidueReport(
  moves: WasteReportMovement[],
  branches: { id: string; name: string }[],
  residues: { id: string; name: string }[],
  filters: WasteReportFilters,
  rates?: PublishedRates,
) {
  const category = filters.category ?? "all";
  const charges = rates?.charges ?? [];
  const branchNames = new Map(branches.map((item) => [item.id, item.name]));
  const residueNames = new Map(
    residues.map((item) => [item.id, normalizeReportResidue(item.name)]),
  );
  for (const line of charges) {
    if (line.branch_id && line.branch_name && !branchNames.has(line.branch_id))
      branchNames.set(line.branch_id, line.branch_name);
    if (
      line.kind === "rental" &&
      line.waste_residue_id &&
      line.residue_name &&
      !residueNames.has(line.waste_residue_id)
    ) {
      residueNames.set(line.waste_residue_id, normalizeReportResidue(line.residue_name));
    }
  }
  const operational = moves.filter((item) => item.operation_type !== "container_placement");
  const labelForBranch = (id: string | null) =>
    id ? branchNames.get(id) || "Filial não identificada" : "Matriz (sem filial/pátio)";
  const labelForResidue = (id: string | null) =>
    id ? residueNames.get(id) || "RESÍDUO NÃO IDENTIFICADO" : "SEM RESÍDUO INFORMADO";
  const branchOptions = Array.from(
    new Map(
      [...operational, ...charges].map((item) => [
        item.branch_id || "__matriz__",
        labelForBranch(item.branch_id),
      ]),
    ).entries(),
  )
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  const residueOptions = Array.from(
    new Set([
      ...operational.map((item) => labelForResidue(item.waste_residue_id)),
      ...charges.flatMap((line) =>
        line.kind === "rental" ? [labelForResidue(line.waste_residue_id)] : [],
      ),
    ]),
  ).sort((a, b) => a.localeCompare(b, "pt-BR"));
  const inScope = (date: string, branchId: string | null) =>
    date.slice(0, 4) === filters.year &&
    (filters.month === "todos" || date.slice(5, 7) === filters.month) &&
    (filters.branch === "all" || (branchId || "__matriz__") === filters.branch);
  // A service has no residue key. Never distribute it across residues by proximity.
  const chargeRows = charges
    .filter(
      (line) =>
        inScope(line.period_start, line.branch_id) &&
        (category === "all" || category === line.kind) &&
        (filters.residue === "all" ||
          (line.kind === "rental" && labelForResidue(line.waste_residue_id) === filters.residue)),
    )
    .map((line) => {
      const amount =
        line.kind === "rental"
          ? [line.quantity, line.monthly_rental_rate].every(validNumber)
            ? cents(line.quantity, line.monthly_rental_rate)
            : null
          : validNumber(line.amount)
            ? cents(1, line.amount)
            : null;
      const value: MovementValue | null =
        amount === null ? null : { [line.kind]: amount, total: amount };
      return {
        id: line.id,
        kind: line.kind,
        date: line.period_start,
        bulletin:
          line.bulletin_number == null
            ? "BM"
            : "BM #" + String(line.bulletin_number).padStart(3, "0"),
        branch: labelForBranch(line.branch_id),
        name:
          line.kind === "rental"
            ? labelForResidue(line.waste_residue_id)
            : line.service_name?.trim() || "Serviço",
        quantity: line.quantity,
        value,
      };
    })
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        b.bulletin.localeCompare(a.bulletin, "pt-BR", { numeric: true }) ||
        a.id.localeCompare(b.id),
    );
  const rows: WasteReportRow[] = operational
    .filter(
      (item) =>
        inScope(item.occurred_on, item.branch_id) &&
        matchesMovementCategory(item, category, rates) &&
        (filters.residue === "all" || labelForResidue(item.waste_residue_id) === filters.residue),
    )
    .map((item) => ({
      id: item.id,
      date: item.occurred_on,
      branch: labelForBranch(item.branch_id),
      residue: labelForResidue(item.waste_residue_id),
      serviceOrder: item.service_order?.trim() || "-",
      kg: Number.isFinite(Number(item.weight_kg)) ? Number(item.weight_kg) : 0,
      value: movementValue(item, rates, category),
    }))
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        a.branch.localeCompare(b.branch, "pt-BR") ||
        a.id.localeCompare(b.id),
    );
  const totalKg = rows.reduce((sum, item) => sum + item.kg, 0);
  const totals = emptyTotals();
  const summaryMap = new Map<
    string,
    {
      name: string;
      kg: number;
      count: number;
      rentalCount: number;
      percentage: number;
    } & ReturnType<typeof emptyTotals>
  >();
  function group(name: string) {
    const entry = summaryMap.get(name) || {
      name,
      kg: 0,
      count: 0,
      rentalCount: 0,
      percentage: 0,
      ...emptyTotals(),
    };
    summaryMap.set(name, entry);
    return entry;
  }
  for (const line of chargeRows) {
    if (line.kind === "rental") {
      const entry = group(line.name);
      entry.rentalCount++;
      addValue(entry, line.value);
    }
    addValue(totals, line.value);
  }
  for (const item of rows) {
    const entry = group(item.residue);
    entry.kg += item.kg;
    entry.count++;
    addValue(entry, item.value);
    addValue(totals, item.value);
  }
  const summary = [...summaryMap.values()]
    .map((item) => ({ ...item, percentage: totalKg > 0 ? (item.kg / totalKg) * 100 : 0 }))
    .sort((a, b) => b.kg - a.kg || a.name.localeCompare(b.name, "pt-BR"));
  const months =
    filters.month === "todos"
      ? Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"))
      : [filters.month];
  const monthly = months.map((month) => ({
    name: new Intl.DateTimeFormat("pt-BR", { month: "short" })
      .format(new Date(2026, Number(month) - 1, 1))
      .replace(".", ""),
    kg: rows
      .filter((item) => item.date.slice(5, 7) === month)
      .reduce((sum, item) => sum + item.kg, 0),
  }));
  const period =
    filters.month === "todos"
      ? `Ano de ${filters.year}`
      : `${new Intl.DateTimeFormat("pt-BR", { month: "long" }).format(new Date(Number(filters.year), Number(filters.month) - 1, 1))} de ${filters.year}`;
  return {
    rows,
    chargeRows,
    category,
    categoryLabel: reportCategories[category],
    totalKg,
    totals,
    summary,
    monthly,
    branchOptions,
    residueOptions,
    period,
    branchLabel:
      filters.branch === "all"
        ? "Todos os pátios e filiais"
        : branchOptions.find((item) => item.id === filters.branch)?.name || "Filial selecionada",
    residueLabel: filters.residue === "all" ? "Todos os resíduos" : filters.residue,
    unitCount: new Set([...rows, ...chargeRows].map((item) => item.branch)).size,
    years: Array.from(
      new Set([
        ...operational.map((item) => item.occurred_on.slice(0, 4)),
        ...charges.map((line) => line.period_start.slice(0, 4)),
      ]),
    )
      .sort()
      .reverse(),
    filters,
  };
}
export type WasteResidueReport = ReturnType<typeof buildWasteResidueReport>;

export function reportScopeNote(report: WasteResidueReport) {
  switch (report.category) {
    case "services":
      return "Serviços do mês do BM, sem vínculo com um resíduo específico. Cada lançamento entra uma única vez.";
    case "rental":
      return "Locação no mês de início do BM. O valor de cada registro considera a quantidade e a tarifa mensal.";
    case "exchange":
      return "Trocas pela data da movimentação, calculadas pela quantidade retirada.";
    case "treatment":
      return "Tratamento pela data da movimentação, calculado pelo peso em kg.";
    default:
      return (
        "Troca e tratamento pela data da movimentação. Locação e serviços pelo mês de início do BM. " +
        (report.filters.residue === "all"
          ? "Serviços entram uma vez no total, sem divisão por resíduo."
          : "Serviços ficam fora do filtro por resíduo. Selecione a categoria Serviços para consultá-los.")
      );
  }
}

export function filterPortalMovementResidues<T extends { residue_name: string | null }>(
  rows: T[],
  selectedResidues: readonly string[],
): T[] {
  if (!selectedResidues.length) return rows;
  const selected = new Set(selectedResidues);
  return rows.filter((row) => selected.has(row.residue_name || "Sem resíduo"));
}

/** The client movement screen already applies its account-scoped filters.
 * Adapt those exact rows without fetching a different client's catalog/data. */
export function buildPortalMovementReport(
  rows: (MovementSource & {
    occurred_on: string;
    branch_name: string | null;
    residue_name: string | null;
    service_order?: string | null;
  })[],
  filters: {
    year: string;
    month: string;
    branch: string;
    residues: readonly string[];
    category?: ReportCategory;
  },
  rates?: PublishedRates,
) {
  const branches = Array.from(
    new Set(rows.map((item) => item.branch_name || "Unidade não informada")),
  ).map((name) => ({ id: name, name }));
  const residues = rows.map((item) => ({
    id: item.waste_residue_id || item.residue_name || "Sem resíduo",
    name: item.residue_name || "Sem resíduo",
  }));
  // This screen uses names as branch keys and accepts multiple residues.
  const selected = new Set(filters.residues.map(normalizeReportResidue));
  const charges = rates?.charges
    .filter(
      (line) =>
        !selected.size ||
        (line.kind === "rental" &&
          selected.has(normalizeReportResidue(line.residue_name || "Sem resíduo"))),
    )
    .map((line) => ({
      ...line,
      branch_id: line.branch_name || "Matriz",
      branch_name: line.branch_name || "Matriz",
    }));
  const model = buildWasteResidueReport(
    rows.map((item) => ({
      ...item,
      branch_id: item.branch_name || "Unidade não informada",
      waste_residue_id: item.waste_residue_id || item.residue_name || "Sem resíduo",
    })),
    branches,
    residues,
    {
      year: filters.year,
      month: filters.month === "all" ? "todos" : filters.month,
      branch: filters.branch,
      residue: "all",
      category: filters.category,
    },
    rates && { ...rates, charges: charges ?? [] },
  );
  const residueLabel = filters.residues.length ? filters.residues.join(", ") : "Todos os resíduos";
  return {
    ...model,
    branchLabel: filters.branch === "all" ? "Todos os pátios e filiais" : filters.branch,
    residueLabel,
    filters: {
      ...model.filters,
      branch: filters.branch,
      residue: filters.residues.length ? residueLabel : "all",
    },
  };
}

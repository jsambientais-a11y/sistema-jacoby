import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  reportCategories,
  reportMoney,
  reportWeight,
  reportScopeNote,
  type ReportCategory,
  type WasteResidueReport,
} from "@/lib/waste-residue-report";

export function ReportCategorySelect({
  value,
  onChange,
}: {
  value: ReportCategory;
  onChange: (value: ReportCategory) => void;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <span className="text-sm font-medium">Categoria</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label="Categoria">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(reportCategories).map(([key, label]) => (
            <SelectItem value={key} key={key}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function ResidueValueSummary({ report }: { report: WasteResidueReport }) {
  const { totals, summary, category, chargeRows } = report;
  const all = category === "all";
  const onlyCharges = category === "services" || category === "rental";
  if (!summary.length && !chargeRows.length)
    return (
      <Card className="p-5 text-center text-sm text-muted-foreground">
        Nenhum lançamento para estes filtros.
      </Card>
    );
  const lines = chargeRows.map((row) => (
    <div
      key={row.kind + row.id}
      className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-sm"
    >
      <div className="min-w-0 flex-1 break-words">
        <div className="font-medium">
          {row.bulletin} · {row.name}
        </div>
        <div className="text-xs text-muted-foreground">
          {row.date.slice(5, 7)}/{row.date.slice(0, 4)} · {row.branch} ·{" "}
          {reportCategories[row.kind]}
          {row.quantity != null && " · " + reportWeight(Number(row.quantity)) + " un."}
        </div>
      </div>
      <strong className="tabular-nums">{reportMoney(row.value?.total)}</strong>
    </div>
  ));
  const columns = all
    ? "lg:grid-cols-[minmax(0,2fr)_repeat(5,minmax(0,1fr))]"
    : "lg:grid-cols-[2fr_1fr_1fr]";
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="font-semibold">{all ? "Valores por resíduo" : report.categoryLabel}</h2>
          <p className="text-sm text-muted-foreground">{reportScopeNote(report)}</p>
        </div>
        <div className="rounded-lg bg-primary/5 px-4 py-2 text-primary">
          <p className="text-xs font-medium">
            {totals.missing ? "Subtotal publicado" : "Total do período"}
          </p>
          <p className="text-lg font-bold tabular-nums">{reportMoney(totals.value?.total)}</p>
        </div>
      </div>
      {all && (
        <div className="grid grid-cols-2 gap-3 border-t bg-muted/40 px-4 py-3 sm:grid-cols-4">
          {(["rental", "exchange", "treatment", "services"] as const).map((key) => (
            <div key={key} className="min-w-0">
              <div className="text-xs text-muted-foreground">{reportCategories[key]}</div>
              <strong className="break-words text-sm tabular-nums">
                {reportMoney(totals.value?.[key])}
              </strong>
            </div>
          ))}
        </div>
      )}
      {category !== "services" && !!summary.length && (
        <>
          <div
            className={
              "hidden gap-2 border-t px-4 py-2 text-right text-xs font-medium text-muted-foreground lg:grid " +
              columns
            }
          >
            <span className="text-left">Resíduo</span>
            <span>{category === "rental" ? "Locações" : "Peso"}</span>
            {all && (
              <>
                <span>Locação</span>
                <span>Troca</span>
                <span>Tratamento</span>
              </>
            )}
            <span>Total</span>
          </div>
          {summary.map(({ name, kg, value, missing, rentalCount }) => (
            <div
              key={name}
              className={
                "grid grid-cols-2 items-center gap-2 border-t px-4 py-3 text-right text-sm tabular-nums [overflow-wrap:anywhere] " +
                columns
              }
            >
              <div className="text-left font-medium">
                {name}
                {!!missing && (
                  <span className="block text-xs text-muted-foreground">
                    {value ? "Valor parcial" : "Sem valor publicado"}
                  </span>
                )}
              </div>
              <span>
                {category === "rental" ? (
                  <>
                    {rentalCount}
                    <span className="lg:hidden">
                      {rentalCount === 1 ? " locação" : " locações"}
                    </span>
                  </>
                ) : (
                  reportWeight(kg) + " kg"
                )}
              </span>
              {all &&
                (["rental", "exchange", "treatment"] as const).map((key) => (
                  <span key={key} className="text-left even:text-right lg:text-right">
                    <span className="block text-xs text-muted-foreground lg:hidden">
                      {reportCategories[key]}
                    </span>
                    {reportMoney(value?.[key])}
                  </span>
                ))}
              <strong className={all ? "text-primary" : "col-span-2 text-primary lg:col-span-1"}>
                <span className="block text-xs lg:hidden">Total</span>
                {reportMoney(value?.total)}
              </strong>
            </div>
          ))}
        </>
      )}
      {!!lines.length &&
        (onlyCharges ? (
          lines
        ) : (
          <details className="border-t">
            <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-primary">
              Conferir locações e serviços por BM ({lines.length})
            </summary>
            {lines}
          </details>
        ))}
      {!!totals.missing && (
        <p className="border-t bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
          Registros sem valor publicado ({totals.missing}) ficam fora da soma em reais. O peso
          informado é mantido.
        </p>
      )}
    </Card>
  );
}

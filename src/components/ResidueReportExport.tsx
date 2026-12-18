import { useMemo, useState } from "react";
import { Download, Eye, FileText } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { usePdfPreview } from "@/components/PdfPreviewDialog";
import jacobyLogo from "@/assets/jacoby-logo-transparent.png";
import {
  categoryHasWeight,
  reportCategories,
  reportMoney,
  reportPdfModes,
  reportWeight,
  type ReportCategory,
  type ReportPdfMode,
  type WasteResidueReport,
} from "@/lib/waste-residue-report";

export function ResidueReportExport({
  clientName,
  report: screen,
  buildReport,
  loading = false,
  error = false,
}: {
  clientName: string;
  report: WasteResidueReport;
  buildReport: (category: ReportCategory) => WasteResidueReport;
  loading?: boolean;
  error?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState(screen.category);
  const [mode, setMode] = useState<ReportPdfMode>(
    categoryHasWeight(screen.category) ? "both" : "values",
  );
  const [exporting, setExporting] = useState(false);
  const { openPdfPreview, pdfPreviewDialog } = usePdfPreview();
  const report = useMemo(
    () => (open && category !== screen.category ? buildReport(category) : screen),
    [buildReport, category, open, screen],
  );
  const hasWeight = categoryHasWeight(category);
  const showWeight = mode !== "values";
  const showCosts = mode !== "weight";
  const empty = !report.rows.length && (!showCosts || !report.chargeRows.length);
  const disabled = loading || error || empty || exporting;
  const generate = async (preview: boolean) => {
    if (disabled) return;
    setExporting(true);
    try {
      const { createWasteResidueReportPdf } = await import("@/lib/waste-residue-report-pdf");
      const response = await fetch(jacobyLogo);
      if (!response.ok)
        throw new Error("Não foi possível carregar a identidade visual do relatório.");
      const { doc, fileName } = createWasteResidueReportPdf({
        clientName,
        report,
        mode,
        logo: new Uint8Array(await response.arrayBuffer()),
      });
      if (preview) {
        openPdfPreview({
          title: report.categoryLabel + " · " + reportPdfModes[mode],
          subtitle: clientName + " · " + report.period,
          fileName,
          url: URL.createObjectURL(doc.output("blob")),
          revokeOnClose: true,
        });
      } else {
        doc.save(fileName);
        setOpen(false);
      }
    } catch (cause) {
      toast.error(
        cause instanceof Error ? cause.message : "Não foi possível gerar o PDF. Tente novamente.",
      );
    } finally {
      setExporting(false);
    }
  };
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!exporting) setOpen(next);
        }}
      >
        <DialogTrigger asChild>
          <Button disabled={loading || error}>
            <FileText className="mr-2 h-4 w-4" />
            Exportar PDF
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] gap-5 overflow-y-auto rounded-xl p-5 sm:max-w-lg">
          <DialogHeader className="pr-6 text-left">
            <DialogTitle>Exportar relatório em PDF</DialogTitle>
            <DialogDescription>As escolhas abaixo valem só para o arquivo.</DialogDescription>
          </DialogHeader>
          <div className="min-w-0 break-words rounded-lg bg-muted/60 px-3 py-2 text-sm">
            <p className="font-medium">{clientName}</p>
            <p className="text-muted-foreground">
              {screen.period} · {screen.branchLabel}{" "}
              {screen.filters.residue !== "all" && " · " + screen.residueLabel}
            </p>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="pdf-category" className="text-sm font-medium">
              Categoria do PDF
            </label>
            <Select
              value={category}
              onValueChange={(value: ReportCategory) => {
                setCategory(value);
                if (!categoryHasWeight(value)) setMode("values");
              }}
            >
              <SelectTrigger id="pdf-category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(reportCategories).map(([key, label]) => (
                  <SelectItem
                    key={key}
                    value={key}
                    disabled={
                      (key === "services" && screen.filters.residue !== "all") ||
                      (mode === "weight" && (key === "services" || key === "rental"))
                    }
                  >
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {screen.filters.residue !== "all" && (
              <p className="text-xs text-muted-foreground">
                Para incluir serviços, deixe todos os resíduos selecionados na tela.
              </p>
            )}
          </div>
          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">O que mostrar no PDF</legend>
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(reportPdfModes) as ReportPdfMode[]).map((id) => (
                <label
                  key={id}
                  className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border p-2 text-center text-sm font-medium leading-tight has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:checked]:text-primary has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
                >
                  <input
                    type="radio"
                    name="pdf-content"
                    className="h-4 w-4 accent-primary"
                    value={id}
                    checked={mode === id}
                    disabled={!hasWeight && id !== "values"}
                    onChange={() => setMode(id)}
                  />
                  {reportPdfModes[id]}
                </label>
              ))}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {!hasWeight
                ? "Locações e serviços são registrados em unidades e não têm peso em kg."
                : mode === "weight"
                  ? "Somente movimentações. O PDF não inclui preços, totais em reais, locações ou serviços."
                  : mode === "values"
                    ? "Inclui os custos da categoria escolhida, sem pesos ou gráficos em kg."
                    : "Inclui o peso das movimentações e os valores publicados."}
            </p>
          </fieldset>
          <div
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3 py-3 text-sm"
          >
            {loading ? (
              "Atualizando dados…"
            ) : error ? (
              "Não foi possível carregar os dados."
            ) : empty ? (
              "Nenhum registro para esta seleção. Escolha outra categoria ou ajuste os filtros."
            ) : (
              <>
                {showWeight && (
                  <span>
                    Peso <strong className="ml-1">{reportWeight(report.totalKg)} kg</strong>
                  </span>
                )}
                {showCosts && (
                  <span>
                    {report.totals.missing ? "Subtotal" : "Total"}{" "}
                    <strong className="ml-1">{reportMoney(report.totals.value?.total)}</strong>
                  </span>
                )}
                {showCosts && !!report.totals.missing && (
                  <span className="w-full text-xs text-muted-foreground">
                    Registros sem valor publicado ({report.totals.missing}) ficam fora da soma.
                  </span>
                )}
              </>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={disabled} onClick={() => void generate(true)}>
              <Eye className="mr-2 h-4 w-4" />
              {exporting ? "Gerando…" : "Visualizar PDF"}
            </Button>
            <Button disabled={disabled} onClick={() => void generate(false)}>
              <Download className="mr-2 h-4 w-4" />
              Baixar PDF
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {pdfPreviewDialog}
    </>
  );
}

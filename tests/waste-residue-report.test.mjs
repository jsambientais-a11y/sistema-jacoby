import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import ts from 'typescript';
const compile=source=>'data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64');
const domain=compile(readFileSync(new URL('../src/lib/waste-residue-report.ts',import.meta.url),'utf8'));
const {
  buildWasteResidueReport,
  buildPortalMovementReport,
  filterPortalMovementResidues,
  indexPublishedRates,
  reportMoney,
} = await import(domain);
const branches=[{id:'a',name:'Filial A'},{id:'b',name:'Filial B'}];
const residues=[{id:'m1',name:'MADEIRA 1'},{id:'m2',name:'Madeira 2'},{id:'l',name:'LIXO COMERCIAL'}];
const move=(id,residue,branch,kg,extra={})=>({id,waste_residue_id:residue,branch_id:branch,weight_kg:kg,occurred_on:'2026-10-01',...extra});
const data=[move('1','m1','a',100.25),move('2','m2','b','200.75'),move('3','l','a',50),move('4',null,null,0),move('5','unknown','a',25),move('6','m1','a',900,{operation_type:'container_placement'}),move('7','l','a',800,{occurred_on:'2025-10-01'}),move('8','l','a',700,{occurred_on:'2026-09-01'})];
const filters={year:'2026',month:'10',branch:'all',residue:'all'};
test("valores publicados seguem o filtro, usam retiradas do BM e distinguem preço zero de preço ausente", () => {
  const rates = indexPublishedRates(
    [
      { id: "1", treatment_rate: "0.20", exchange_rate: 40, removed_quantity: 2 },
      { id: "2", treatment_rate: "0.10", exchange_rate: 0, removed_quantity: 0 },
      { id: "3", treatment_rate: 0, exchange_rate: 0, removed_quantity: 1 },
      { id: "6", treatment_rate: 10, exchange_rate: 500, removed_quantity: 1 },
      { id: "7", treatment_rate: 10, exchange_rate: 500, removed_quantity: 1 },
    ],
    [],
  );
  const model = buildWasteResidueReport(data, branches, residues, filters, rates);
  assert.deepEqual(model.totals, {
    value: { treatment: 4013, exchange: 8000, total: 12013 },
    missing: 2,
  });
  assert.equal(model.summary.find((x) => x.name === "MADEIRA").value.total, 12013);
  assert.equal(reportMoney(model.rows.find((x) => x.id === "3").value.total), "R$ 0,00");
  assert.equal(reportMoney(model.rows.find((x) => x.id === "4").value?.total), "—");
  const selected = buildWasteResidueReport(
    data,
    branches,
    residues,
    { ...filters, branch: "a", residue: "MADEIRA" },
    rates,
  );
  assert.equal(selected.totals.value.total, 10005);
  assert.equal(selected.totals.missing, 0);
});
test("histórico só usa a tarifa publicada do próprio relatório e resíduo antes de agrupar madeiras", () => {
  const history = ["m1", "m2", "m1", "m1"].map((id, i) => ({
    ...move(String(i), id, "a", 10, {
      removed_quantity: 2,
      report_id: ["r", "r", "other", "excluded"][i],
    }),
    branch_name: "Filial A",
    residue_name: i === 1 ? "MADEIRA 2" : "MADEIRA 1",
  }));
  const rates = indexPublishedRates(
    [{ id: "2", treatment_rate: 100, exchange_rate: 0, removed_quantity: 0 }],
    [
      {
        report_id: "r",
        waste_residue_id: "m1",
        treatment_rate: "1.2",
        exchange_rate: 10,
        excluded: false,
      },
      {
        report_id: "r",
        waste_residue_id: "m2",
        treatment_rate: 1,
        exchange_rate: 0,
        excluded: false,
      },
      {
        report_id: "excluded",
        waste_residue_id: "m1",
        treatment_rate: 100,
        exchange_rate: 1,
        excluded: true,
      },
    ],
  );
  const report = buildPortalMovementReport(
    history,
    { year: "2026", month: "10", branch: "all", residues: [] },
    rates,
  );
  const annual = buildWasteResidueReport(history, branches, residues, filters, rates);
  assert.deepEqual(report.totals, annual.totals);
  assert.equal(report.summary.length, 1);
  assert.equal(report.summary[0].missing, 2);
  assert.equal(report.totalKg, 40);
  assert.deepEqual(report.totals.value, { treatment: 2200, exchange: 2000, total: 4200 });
  assert.equal(buildWasteResidueReport(history, branches, residues, filters).totals.value, null);
});
test('year, month, branch and residue narrow the same rows used by totals and detail',()=>{
 const report=buildWasteResidueReport(data,branches,residues,{...filters,branch:'a',residue:'MADEIRA'});
 assert.deepEqual(report.rows.map(item=>item.id),['1']);assert.equal(report.totalKg,100.25);assert.equal(report.monthly[0].kg,100.25);
 const wood=buildWasteResidueReport(data,branches,residues,{...filters,residue:'MADEIRA'});
 assert.equal(wood.totalKg,301);assert.equal(wood.summary.length,1);assert.equal(wood.rows.length,2);
});
test('missing catalog labels and zero-weight records are retained; container placements are excluded',()=>{
 const report=buildWasteResidueReport(data,branches,residues,filters);
 assert.equal(report.rows.length,5);assert.equal(report.totalKg,376);assert.equal(report.summary.length,4);
 assert.equal(report.summary.reduce((sum,item)=>sum+item.kg,0),report.totalKg);
 assert.equal(report.summary.reduce((sum,item)=>sum+item.count,0),report.rows.length);
 assert.ok(report.summary.some(item=>item.name==='RESÍDUO NÃO IDENTIFICADO'));
 assert.ok(report.summary.some(item=>item.name==='SEM RESÍDUO INFORMADO'&&item.count===1));
 assert.ok(Math.abs(report.summary.reduce((sum,item)=>sum+item.percentage,0)-100)<1e-8);
});
test('annual evolution and no-match filters have no hidden totals',()=>{
 const annual=buildWasteResidueReport(data,branches,residues,{...filters,month:'todos'});
 assert.equal(annual.monthly.length,12);assert.equal(annual.totalKg,1076);assert.equal(annual.monthly[8].kg,700);
 const empty=buildWasteResidueReport(data,branches,residues,{...filters,branch:'b',residue:'LIXO COMERCIAL'});
 assert.equal(empty.rows.length,0);assert.equal(empty.totalKg,0);assert.equal(empty.summary.length,0);
});
const pdfSource=readFileSync(new URL('../src/lib/waste-residue-report-pdf.ts',import.meta.url),'utf8')
  .replace('from "jspdf"',`from ${JSON.stringify(import.meta.resolve('jspdf'))}`)
  .replace('from "./waste-residue-report"',`from ${JSON.stringify(domain)}`);
const {createWasteResidueReportPdf}=await import(compile(pdfSource));

test('multi-page PDF handles a long client name and keeps all source movements in the report model',async()=>{
 const many=Array.from({length:137},(_,i)=>move(String(i),'l','a',12.5,{service_order:'OS-'+i}));
 const report=buildWasteResidueReport(many,branches,residues,filters);
 const {doc,fileName}=createWasteResidueReportPdf({clientName:'Empresa Exemplo com Razão Social Extensa para Conferência de Paginação de Relatórios Ambientais',report});
 assert.equal(report.rows.length,137);assert.equal(report.totalKg,1712.5);assert.ok(doc.getNumberOfPages()>3);
 assert.ok(Buffer.from(doc.output('arraybuffer')).subarray(0,4).equals(Buffer.from('%PDF')));
 assert.match(fileName,/2026-10\.pdf$/);
});

test("client can combine residues and export the filtered month without hidden rows", () => {
  const rows = [
    { id: "mixed", occurred_on: "2026-03-12", residue_name: "SUCATA MISTA", weight_kg: 1250.5 },
    { id: "msc", occurred_on: "2026-03-14", residue_name: "SUCATA - MSC", weight_kg: 250 },
    { id: "paper", occurred_on: "2026-03-14", residue_name: "PAPELÃO", weight_kg: 300 },
    { id: "later", occurred_on: "2026-04-14", residue_name: "SUCATA MISTA", weight_kg: 400 },
    { id: "unknown", occurred_on: "2026-03-14", residue_name: null, weight_kg: 20 },
  ].map((row) => ({ ...row, branch_name: "Unidade A" }));
  const residues = ["SUCATA MISTA", "SUCATA - MSC"];
  const selected = filterPortalMovementResidues(rows, residues);
  assert.deepEqual(selected.map((row) => row.id), ["mixed", "msc", "later"]);
  const report = buildPortalMovementReport(selected, { year: "2026", month: "03", branch: "Unidade A", residues });
  assert.deepEqual(report.rows.map((row) => row.id).sort(), ["mixed", "msc"]);
  assert.equal(report.totalKg, 1500.5);
  assert.equal(report.summary.length, 2);
  assert.equal(report.branchLabel, "Unidade A");
  assert.equal(report.residueLabel, "SUCATA MISTA, SUCATA - MSC");
  assert.equal(report.monthly.length, 1);
  assert.equal(report.monthly[0].kg, 1500.5);

  const annual = buildPortalMovementReport(filterPortalMovementResidues(rows, []), { year: "2026", month: "all", branch: "all", residues: [] });
  assert.equal(annual.rows.length, rows.length);
  assert.equal(annual.filters.month, "todos");
  assert.equal(annual.monthly.length, 12);
  assert.equal(annual.branchLabel, "Todos os pátios e filiais");
  assert.equal(annual.residueLabel, "Todos os resíduos");
  assert.deepEqual(filterPortalMovementResidues(rows, ["Sem resíduo"]).map((row) => row.id), ["unknown"]);
  assert.deepEqual(filterPortalMovementResidues(rows, ["VIDRO"]), []);
});

const baseLine = {
  id: "line", bulletin_number: 15, period_start: "2026-10-01",
  branch_id: "a", branch_name: "Filial A", quantity: 2,
};
const rent = {
  ...baseLine, kind: "rental", waste_residue_id: "m2", residue_name: "Madeira 2", monthly_rental_rate: "25.50",
};
const service = { ...baseLine, kind: "services", service_name: "Limpeza", amount: "150.50" };
const receipts = indexPublishedRates(
  [{id:"1", treatment_rate: 1, exchange_rate: 10, removed_quantity: 2},
   {id:"2", treatment_rate: 0.5, exchange_rate: 25, removed_quantity: 0}],
  [],
  [
    rent, rent, service, service,
    {...service, id:"prev",period_start:"2026-09-01",amount:999},
    {...service, id:"other",branch_name:"Filial B",branch_id:"b",amount:25},
    {...rent,id:"new",period_start:"2027-01-01",monthly_rental_rate:999},
  ],
);
const sampleMovements = [move("1","m1","a",100),move("2","m2","a",20)];
const samplePortal = sampleMovements.map((row)=>({...row, branch_name:"Filial A",residue_name:"MADEIRA"}));
test("as quatro categorias contam cada cobrança do BM uma vez e mantêm o peso e as quantidades operacionais",()=>{
  const model = buildWasteResidueReport(sampleMovements,branches,residues,{...filters,branch:"a"},receipts);
  assert.deepEqual(model.totals,{value:{rental:5100, exchange:2000, treatment:11000,services:15050,total:33150}, missing:0});
  assert.equal(model.rows.length,2);
  assert.equal(model.chargeRows.length,2);
  assert.equal(model.totalKg,120);
  assert.equal(model.summary.length,1);
  assert.equal(model.summary[0].name,"MADEIRA");
  assert.equal(model.summary[0].value.total,18100);
  assert.deepEqual(model.years,["2027","2026"]);
  const all = buildWasteResidueReport(sampleMovements,branches,residues,filters,receipts);
  assert.equal(all.totals.value.services,17550);
  assert.equal(all.totals.value.total,35650);
});
test("Movimentações e Relatórios aplicam a mesma categoria e filial, inclusive serviços sem resíduo",()=>{
  for(const [category,expected,records] of [["all",33150,2],["services",15050,0],["rental",5100,0],["exchange",2000,1],["treatment",11000,2]]) {
    const annual = buildWasteResidueReport(sampleMovements,branches,residues,{...filters,category,branch:"a"},receipts);
    const portal = buildPortalMovementReport(samplePortal,{year:"2026",month:"10",category,branch:"Filial A",residues:[]},receipts);
    assert.deepEqual(annual.totals,portal.totals);
    assert.equal(annual.totals.value.total,expected);
    assert.equal(annual.rows.length,records);
    assert.equal(annual.rows.length,portal.rows.length);
    if(category==="services"){
      assert.equal(annual.summary.length,0);
      assert.equal(annual.chargeRows[0].bulletin,"BM #015");
      assert.equal(annual.chargeRows[0].quantity,2);
      assert.equal(annual.chargeRows[0].value.total,15050);
    }
  }
});
test("o filtro por resíduo mantém a locação correspondente e nunca rateia serviços",()=>{
  const model = buildWasteResidueReport(sampleMovements,branches,residues,{...filters,residue:"MADEIRA"},receipts);
  const portal = buildPortalMovementReport(samplePortal,{year:"2026",month:"10",branch:"all",residues:["MADEIRA","PAPELÃO"]},receipts);
  assert.deepEqual(model.totals.value,{rental:5100,exchange:2000,treatment:11000,total:18100});
  assert.deepEqual(model.totals,portal.totals);
  assert.equal(model.chargeRows.length,1);
  const other = buildPortalMovementReport([],{year:"2026",month:"10",branch:"all",residues:["PAPELÃO"]},receipts);
  assert.equal(other.chargeRows.length,0);
  assert.equal(other.totals.value,null);
});
test("sem movimentação, o mês do BM e a matriz mantêm locação zero e serviços sem catálogo",()=>{
  const rates=indexPublishedRates([],[],[
    {...rent,branch_id:null,branch_name:null,monthly_rental_rate:0,started_on:"2026-09-02"},
    {...service,branch_id:null,branch_name:null,service_name:null,execution_date:"2026-09-12"}
  ]);
  const annual=buildWasteResidueReport([],[],[],{...filters,branch:"__matriz__"},rates);
  const portal=buildPortalMovementReport([],{year:"2026",month:"10",branch:"Matriz",residues:[]},rates);
  assert.deepEqual(annual.totals,portal.totals);
  assert.equal(annual.totals.value.total,15050);
  assert.equal(annual.chargeRows.find(row=>row.kind==="services").name,"Serviço");
  assert.equal(annual.rows.length,0);
  assert.deepEqual(annual.residueOptions,["MADEIRA"]);
  assert.equal(annual.summary[0].count,0);
  assert.equal(annual.summary[0].value.rental,0);
  assert.equal(annual.summary[0].value.treatment,undefined);
  assert.equal(annual.totalKg,0);
  assert.equal(annual.unitCount,1);
  assert.equal(buildWasteResidueReport([],[],[],{...filters,month:"09"},rates).chargeRows.length,0);
});

function pdfFor(category, mode, rows = sampleMovements, pricing = receipts) {
  const report = buildWasteResidueReport(rows, branches, residues, {...filters, branch:"a", category}, pricing);
  const {doc, fileName} = createWasteResidueReportPdf({clientName:"Empresa de teste", report, mode});
  return {commands:doc.internal.pages.flat().join("\n"), fileName, report};
}

test("PDF de uma categoria mantém somente os custos selecionados e preserva a visão completa", () => {
  const screen = pdfFor("all", "both");
  const exchange = pdfFor("exchange", "values");
  const treatment = pdfFor("treatment", "values");
  assert.match(exchange.commands, /R\$ 20,00/);
  assert.doesNotMatch(exchange.commands, /tratamento|limpeza|peso|kg|R\$ 110,00/i);
  assert.match(exchange.fileName, /troca-somente-valores/);
  assert.match(treatment.commands, /R\$ 110,00/);
  assert.doesNotMatch(treatment.commands, /troca|limpeza|peso|kg|R\$ 20,00/i);
  assert.match(screen.commands, /R\$ 331,50/);
  assert.match(screen.commands, /120 kg/);
  assert.equal(screen.report.rows.length, 2);
  assert.equal(screen.report.chargeRows.length, 2);
});

test("PDF somente kg omite todos os valores, inclusive nas páginas seguintes, e ignora locações e serviços", () => {
  const charges = indexPublishedRates([
    {id:"1", removed_quantity:2, exchange_rate:10, treatment_rate:1},
  ], [], [service, {...rent, residue_name:"METAL", waste_residue_id:"extra"}]);
  const many = Array.from({length:80}, (_,i)=>move(String(i),"m1","a",100,{service_order:"OS-"+i}));
  const all = pdfFor("all", "weight", many, charges);
  assert.match(all.commands,/8\.000 kg/);
  assert.match(all.commands,/OS-79/);
  assert.doesNotMatch(all.commands,/R\$|TOTAL|SUBTOTAL|limpeza|METAL|valor|troca|tratamento|BM #/i);
  for (const [category,kg] of [["exchange",100],["treatment",120]]) {
    const result = pdfFor(category, "weight");
    assert.ok(result.commands.includes(kg + " kg"));
    assert.doesNotMatch(result.commands,/R\$|valor|limpeza|BM #/i);
  }
});

test("PDF de valores sem kg e categorias sem peso não apresentam peso fictício", () => {
  for (const [category,total] of [["rental","51,00"],["services","150,50"],["all","331,50"]]) {
    const {commands} = pdfFor(category, "values");
    assert.ok(commands.includes("R$ " + total));
    assert.doesNotMatch(commands, /kg|peso/i);
    if (category !== "all") assert.throws(()=>pdfFor(category,"weight"),/movimentações/);
  }
  assert.throws(()=>pdfFor("all","weight",[]),/movimentações/);
  const missing = pdfFor("treatment","values",data);
  assert.match(missing.commands,/SUBTOTAL/);
  assert.doesNotMatch(missing.commands,/kg|peso/i);
});

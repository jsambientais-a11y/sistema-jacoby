import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import ts from 'typescript';
const {outputText}=ts.transpileModule(readFileSync(new URL('../src/lib/task-process-templates.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const {captureProcessTemplate:capture,instantiateProcessSteps:instantiate,readProcessTemplates:read,storeProcessTemplate:store}=await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const task={id:'original',title:'Limpeza Caixa de Gordura',description:'Procedimento',priority:'high',column_id:'faturado',assignee_id:'juliana',due_date:'2026-09-30T15:00:00Z',client_id:'old-client',completed_at:'done',status:'done'};
const steps=[{id:'old-2',title:'Emitir NF',notes:'Conferir valores',assignee_id:'luana',due_date:'2026-10-02T15:00:00Z',done:true,position:2},{id:'old-1',title:'Enviar OS',notes:null,assignee_id:'angela',due_date:'2026-09-29T15:00:00Z',done:true,position:1}];
const model=()=>capture(task,steps,'Limpeza padrão','model','2026-10-24T12:00:00Z');
test('salva roteiro ordenado sem cliente, status, datas antigas ou conclusoes',()=>{const result=model();assert.equal(result.steps[0].title,'Enviar OS');assert.equal(result.steps[1].notes,'Conferir valores');for(const key of ['client_id','status','completed_at','due_date'])assert.equal(key in result,false);assert.equal('done' in result.steps[0],false);assert.equal('id' in result.steps[0],false);assert.equal(steps[0].id,'old-2')});
test('instancia novos IDs e etapas pendentes com prazos relativos ao novo processo',()=>{let count=0;const rows=instantiate(model(),'new-task','2026-11-10',true,()=>`new-${++count}`);assert.deepEqual(rows.map(row=>row.done),[false,false]);assert.deepEqual(rows.map(row=>row.due_date?.slice(0,10)),['2026-11-09','2026-11-12']);assert.ok(rows.every(row=>row.task_id==='new-task'));assert.equal(rows[0].assignee_id,'angela');assert.equal(rows[1].assignee_id,'luana');assert.equal(rows[0].id,'new-1')});
test('responsaveis podem ser redefinidos sem alterar modelo',()=>{const original=model();const rows=instantiate(original,'new','2026-11-10',false,()=>crypto.randomUUID());assert.ok(rows.every(row=>row.assignee_id===null));assert.equal(original.steps[0].assigneeId,'angela')});
test('etapas sem prazo continuam sem prazo; nome e prazo do processo sao obrigatorios',()=>{const original=capture({...task,due_date:null},steps,'Padrao','m','now');assert.ok(original.steps.every(step=>step.offsetDays===null));assert.ok(instantiate(original,'new','2026-11-10',true,()=>crypto.randomUUID()).every(row=>row.due_date===null));assert.throws(()=>capture(task,steps,' ','m','now'),/nome/);assert.throws(()=>instantiate(model(),'new','',true,()=>''),/prazo/)});
test('salvar e reabrir biblioteca persiste modelos isolados por conta e projeto',()=>{const data=new Map();const storage={getItem:key=>data.get(key)||null,setItem:(key,value)=>data.set(key,value)};store(storage,'project:user1',model());assert.equal(read(storage,'project:user1')[0].steps.length,2);assert.deepEqual(read(storage,'project:user2'),[]);assert.deepEqual(read(storage,'other-project:user1'),[]);store(storage,'project:user1',{...model(),name:'Atualizado'});assert.equal(read(storage,'project:user1').length,1);assert.equal(read(storage,'project:user1')[0].name,'Atualizado')});
test('erro de armazenamento nao e escondido nem remove dados anteriores',()=>{const storage={getItem:()=>'{invalid',setItem:()=>assert.fail('nao deve apagar')};assert.throws(()=>store(storage,'key',model()));assert.throws(()=>store({getItem:()=>null,setItem:()=>{throw new Error('quota');}},'key',model()),/quota/)});
test('processos de dois clientes sao independentes e nao compartilham as etapas originais',()=>{const original=model();const first=instantiate(original,'client-a-task','2026-11-10',true,()=>crypto.randomUUID());const second=instantiate(original,'client-b-task','2026-12-05',true,()=>crypto.randomUUID());first[0].done=true;assert.equal(second[0].done,false);assert.notEqual(first[0].id,second[0].id);assert.equal(second[0].task_id,'client-b-task');assert.equal(second[0].due_date.slice(0,10),'2026-12-04')});

test('recusa datas inexistentes e etapas em branco antes de criar qualquer processo',()=>{assert.throws(()=>instantiate(model(),'new','2026-02-30',true,()=>''),/prazo/);const invalid=model();invalid.steps[0].title=' ';assert.throws(()=>instantiate(invalid,'new','2026-11-10',true,()=>''),/título/)});

test('um modelo sem tarefa de origem pode ser salvo, reaberto e usado', () => {
  let data = null;
  const storage = { getItem: () => data, setItem: (_, value) => { data = value; } };
  const standalone = { ...model(), sourceTaskId: null };
  store(storage, 'team', standalone);
  const [restored] = read(storage, 'team');
  assert.deepEqual(restored, standalone);
  const entries = instantiate(restored, 'task-created-later', '2026-12-01', false, () => crypto.randomUUID());
  assert.equal(entries.length, 2);
  assert.ok(entries.every((entry) => entry.task_id === 'task-created-later'));
});

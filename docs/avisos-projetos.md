# Avisos da Gestão de Processos

O cadastro de tarefas funciona antes da migração de e-mail. Se o PostgREST rejeitar a coluna `tasks.project_email_ready` no cache de esquema (PGRST204), o formulário repete apenas a inclusão, com o mesmo ID e sem esse campo. Nesse caso, o processo fica salvo sem programar o aviso de criação. Outros erros continuam visíveis, sem nova tentativa automática.

Cada cartão novo salvo com um responsável interno ativo entra na fila de criação. A etapa vem da coluna do Kanban, com o status cadastrado como alternativa. Anexos e subtarefas que criam um rascunho ainda não liberam o e-mail. Cada ocorrência criada em série é um cartão distinto e gera seu próprio aviso. Salvar um modelo sem iniciar um processo não gera aviso.

Às 8h de São Paulo, inclusive aos fins de semana, a rotina prepara um resumo por responsável com os cartões em atraso, inclusive os antigos. Com hora definida, vale o horário do dia. Sem hora, o atraso começa no dia seguinte. Não há resumo vazio nem envio separado por subtarefa. A fila é consultada a cada minuto em lotes de até cinco mensagens.

O endereço vem da conta confirmada no Auth. O endereço da JS recebe cópia. Para a própria caixa da JS e o login administrativo da Juliana, a entrega vai uma única vez para a JS. Não entram clientes do portal, usuários sem permissão de Gestão de Processos, contas desativadas, cartões sem responsável, concluídos, na lixeira ou demonstrativos. A fila revalida o responsável ao preparar o envio e descarta avisos que perderam o vínculo original. A mudança de responsável não dispara uma segunda criação.

## Responsáveis de cada subtarefa

Em **Gestão de Processos → Subtarefas**, selecione uma ou mais pessoas em **Responsáveis**. Em uma etapa já criada, abra a seta **Responsáveis e arquivos** ou clique no nome no Kanban. A opção **Limpar** permite deixar a etapa sem responsável.

Cada pessoa adicionada recebe um aviso individual no sino e pode abrir a tarefa por ele. Quem se inclui não recebe o próprio aviso. Remover uma pessoa retira o aviso vinculado a essa etapa. Alterar a ordem, o título ou o prazo preserva os avisos lidos. Os avisos gerais da tarefa e as inscrições de e-mail seguem regras independentes. O filtro **Atribuídas a mim** inclui uma tarefa uma só vez, mesmo que a pessoa participe de várias etapas.

A migração `20261218213000_subtask_assignees.sql` depende de `20261218193000_process_client_access.sql` e deve preceder a atualização da interface. Ela preserva o responsável antigo e não dispara avisos retroativos. Avisos históricos sem identificador da subtarefa são mantidos. A seleção é restrita aos acessos internos ativos com permissão para a empresa. Escolher um responsável não altera o cadastro de permissões nem restringe a visibilidade das outras etapas da tarefa.

## Verificação local

- `bash scripts/test-process-access-sql.sh` valida o escopo por cliente, o envio individual ao sino, a troca de responsáveis e a compatibilidade com etapas antigas.
- `node --test tests/subtask-assignees.test.mjs` confere a seleção e os filtros de responsáveis.

- `bash scripts/test-project-emails-sql.sh` cria um Postgres temporário sem rede e simula o agendador, o Vault e a saída HTTP.
- `node --test tests/project-emails.test.mjs tests/task-notifications.test.mjs` usa um provedor fictício.
- `deno check --no-lock --node-modules-dir=manual supabase/functions/send-project-emails/index.ts` valida a função.
- `npm run typecheck` e `npm run build` validam o aplicativo.

## Ativação exclusiva da Jacoby

1. Confirmar o projeto de destino e o endereço da função em `supabase/ops/enable-project-emails.sql`. Conferir os e-mails dos responsáveis, as séries previstas e o acesso da JS. Não executar o script em cópias de outros clientes.
2. Aplicar apenas `20261218180000_project_email_notifications.sql` antes de atualizar a interface. A coluna nova é necessária ao formulário. A fila começa desativada. Registros anteriores não recebem aviso retroativo de criação.
3. Confirmar `RESEND_API_KEY` e `BILLING_EMAIL_FROM` já usados pelos boletins. Gerar um segredo aleatório exclusivo de alta entropia (32 bytes ou mais). Guardar o mesmo valor como `PROJECT_EMAIL_CRON_SECRET` nas funções e `project_email_cron_secret` no Vault. Não inserir credenciais no repositório, no texto do cron ou no navegador.
4. Publicar apenas a função `send-project-emails` e a versão compatível do formulário. A função valida o segredo dedicado antes de consultar qualquer registro. Testar em ambiente isolado com caixa controlada. Atualizar os navegadores antes de ativar para que rascunhos sejam identificados.
5. A ativação real requer autorização de envio. Com o cron em UTC, executar separadamente `supabase/ops/enable-project-emails.sql`. A partir daí novos cartões podem gerar e-mails reais. O primeiro resumo inclui os atrasos já existentes.
6. Conferir a contagem em `select state, count(*) from project_mail.jobs group by state` e os dois agendamentos em `cron.job`. A aceitação pelo provedor não comprova chegada à caixa. Em falhas, verificar `last_error` e o provedor antes de repetir um envio. O sistema usa a mesma chave de idempotência nas tentativas de cada mensagem e interrompe após cinco tentativas. Resumos antigos não são reenviados no dia seguinte.

Para pausar a fila e a geração de avisos, executar `update project_mail.settings set enabled=false` no projeto correto. Entregas já em curso podem terminar. Ao reativar, revisar pendências antes de liberar o processamento.

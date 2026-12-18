# Avisos da Gestão de Processos

O cadastro de tarefas funciona antes da migração de e-mail. Se o PostgREST rejeitar a coluna `tasks.project_email_ready` no cache de esquema (PGRST204), o formulário repete apenas a inclusão, com o mesmo ID e sem esse campo. Nesse caso, o processo fica salvo sem programar o aviso de criação. Outros erros continuam visíveis, sem nova tentativa automática.

## Acesso individual em Gestão de Processos

Um colaborador com acesso exclusivo a Processos e uma única empresa vê os cartões em que é responsável, colaborador ou responsável por uma etapa. Pode retomar seus próprios rascunhos. Admin e Portal do Cliente têm fluxos próprios. Os acessos internos normais continuam com a visibilidade dos processos autorizados.

No cartão compartilhado, mantenha somente informações comuns na tarefa principal, inclusive no título, prazo, descrição e anexos gerais. Cada acesso individual vê só as etapas atribuídas a ele. Uma etapa com dois responsáveis compartilha o título, as instruções e o prazo entre os dois. Para instruções ou datas diferentes, crie etapas separadas.

Em cartões com etapas, cada acesso individual recebe por e-mail apenas suas etapas. Em cartões sem etapas, o responsável direto e os colaboradores individuais recebem o aviso da tarefa. O resumo individual das 8h usa apenas os itens em atraso ainda autorizados. Uma inscrição anterior na empresa não amplia o acesso individual.

## Solicitações publicadas com inscrição de empresa

As regras desta seção valem para inscrições de acessos que não sejam individuais.

O aviso geral de publicação no modo `process` vai somente para o login inscrito em `project_mail.subscriptions`, sem cópias. A inscrição contém o ID do usuário, a empresa autorizada e o endereço confirmado do login em minúsculas. A fila confere a conta, o endereço e o escopo de clientes a cada tentativa. A mudança de endereço, a desativação ou a perda do vínculo bloqueia a entrega. Apenas inscrever um endereço não concede acesso. A seleção de uma empresa no cadastro também não inscreve ninguém automaticamente.

O aviso é gerado uma vez por tarefa, empresa e login, quando o formulário termina de salvar uma solicitação já publicada ou quando a equipe a publica depois. Marque **Solicitar documento a este cliente** e **Exibir a solicitação no portal do cliente**. O acesso inscrito recebe um aviso no sino e um e-mail com empresa, título, descrição (até 6.000 caracteres do editor), situação, prazo e link. Comentários, anexos e detalhes internos do quadro ficam de fora. Os avisos do próprio portal continuam independentes.

Às 8h de São Paulo, inclusive aos fins de semana, o sistema reúne as solicitações publicadas em atraso da empresa em um e-mail, inclusive as anteriores à ativação. Sem horário, o atraso começa no dia seguinte ao prazo. Se houver horário, entra quando ele já passou. Uma solicitação entregue, concluída, despublicada, de demonstração ou na lixeira fica de fora. Sem atrasos não há resumo. As tentativas de entrega são verificadas a cada minuto.

O modo anterior `assignee` com cópia interna é separado e fica inativo. O script de ativação exige o modo `process`, fila sem pendências e um único vínculo válido.

## Responsáveis de cada subtarefa

Em **Gestão de Processos → Subtarefas**, selecione uma ou mais pessoas em **Responsáveis**. Em uma etapa já criada, abra a seta **Responsáveis** ou clique no nome no Kanban. A opção **Limpar** permite deixar a etapa sem responsável.

Cada pessoa adicionada recebe um aviso individual no sino e pode abrir a tarefa por ele. Quem se inclui não recebe o próprio aviso. Remover uma pessoa retira o aviso vinculado a essa etapa. Alterar a ordem, o título ou o prazo preserva os avisos lidos. Os avisos gerais da tarefa e as inscrições de e-mail seguem regras independentes. O filtro **Atribuídas a mim** inclui uma tarefa uma só vez, mesmo que a pessoa participe de várias etapas.

A migração `20261218213000_subtask_assignees.sql` depende de `20261218193000_process_client_access.sql` e deve preceder a atualização da interface. Ela preserva o responsável antigo e não dispara avisos retroativos. Avisos históricos sem identificador da subtarefa são mantidos. A seleção é restrita aos acessos internos ativos com permissão para a empresa. A escolha de responsáveis respeita o escopo de clientes definido no cadastro.

### E-mails individuais das etapas

Para cada responsável selecionado, o sistema envia um e-mail ao atribuir a etapa e um resumo às 8h de Brasília se houver subtarefas vencidas. Uma etapa sem prazo fica fora do resumo. O prazo usado é o da etapa, com atraso a partir do dia seguinte. O aviso da etapa inclui a descrição dessa etapa e as instruções do pedido ativo, quando houver.

Cada e-mail contém o nome do processo, a etapa, a empresa quando houver, a situação, o prazo e um link para abrir a tarefa. Não há cópia para a equipe. O login interno da Juliana usa o endereço de entrega da JS somente quando ela é uma das escolhidas. O envio usa a seleção explícita em `assignee_ids`. Vínculos antigos somente em `assignee_id` permanecem sem envio retroativo. Um pedido novo também pode ser feito ao responsável único de uma etapa antiga. Remover uma pessoa cancela a entrega pendente. A fila verifica de novo as permissões por empresa, a atribuição e a situação da etapa e da tarefa antes de cada tentativa.

Para ativar em uma instalação autorizada, publique a função `send-project-emails` compatível, aplique `20261218220000_subtask_emails.sql` e habilite `subtask_emails_enabled` em `project_mail.settings` no modo `process`. A migração deixa a opção desligada. O agendador existente usa a fila `project_mail.jobs` com `audience='subtask'`. O resumo é individual e separado do resumo de solicitações publicadas.

## Documentos da subtarefa

Na edição do cartão, em **Arquivos**, a equipe pode escolher o local dos anexos ou fazer um pedido individual.

- **Local dos arquivos** permite selecionar a tarefa ou uma subtarefa. Os arquivos gerais são compartilhados com todos que têm acesso ao cartão. Para anexar diretamente na etapa, use **Anexar arquivos** na linha da subtarefa no Kanban ou na edição.
- **Solicitar documento** cria uma subtarefa separada para um único acesso ativo da empresa em Gestão de Processos. Selecione o acesso, defina o prazo e informe o documento e as instruções. A opção funciona independentemente da publicação no Portal do Cliente. Em um novo cartão, salve também a tarefa para liberar os avisos.
- **Responder** abre o pedido do acesso individual. Escolha **Enviar documentos** para devolver um ou mais arquivos. Mesmo em um cartão compartilhado, outro acesso individual não vê essa resposta.

Na própria subtarefa, os pedidos são direcionados aos responsáveis daquela etapa.

- **Anexar arquivos** salva vários arquivos de referência, até 10 MB por arquivo, visíveis para quem acessa a etapa. Não é necessário ter um pedido.
- **Solicitar documentos** permite à equipe definir o pedido para os responsáveis da etapa, com o prazo da própria etapa. Também é possível solicitar ao cadastrar uma etapa. O pedido usa o aviso de atribuição quando ele ainda está na fila.
- **Enviar documentos** registra a resposta do responsável ao pedido atual. Um acesso individual só vê as próprias respostas e os arquivos de referência. A equipe autorizada pode conferir o envio. O solicitante recebe aviso no sino e, quando a resposta vem de acesso individual, Juliana também recebe. Quem enviou não recebe o próprio aviso.
- **Editar pedido** abre uma nova solicitação quando o texto muda. **Encerrar pedido** preserva os arquivos. Entregar documentos não conclui automaticamente a etapa. As respostas anteriores continuam identificadas e não contam como respostas ao novo pedido.

O bucket privado é `task-attachments`. As respostas têm vínculo com o pedido e a etapa em `subtask_attachments`. A tela não usa links públicos e os e-mails incluem apenas um link para a tarefa no sistema. Para uma instalação já no modo de avisos por etapa, aplicar em ordem `20261218230000_individual_process_access.sql` e `20261218231000_process_step_documents.sql` com a versão compatível de `send-project-emails` antes da atualização da interface.

## Retorno de documentos

Uma solicitação publicada e pendente gera um aviso no sino da Juliana quando o cliente vinculado anexa um arquivo ou quando o acesso inscrito de Gestão de Processos faz isso na empresa autorizada. O banco confere a conta, a localização e o proprietário do arquivo no Storage. O mesmo aviso volta a ficar como não lido a cada novo anexo da solicitação e mostra o arquivo mais recente.

**Concluir envio** substitui o aviso temporário pela confirmação de entrega e mantém a tarefa aberta para conferência. Anexar sem concluir mantém o prazo e os lembretes. O retorno não envia e-mail à Jacoby. A migração `20261218210000_client_attachment_notice.sql` depende das migrações de entrega pelo portal, escopo por empresa e inscrições de avisos. Ela não recria avisos de anexos antigos.

## Verificação local

- `bash scripts/test-process-access-sql.sh` valida o escopo por cliente, o envio individual ao sino e por e-mail, a troca de responsáveis, o resumo de atrasos e a compatibilidade com etapas antigas.
- `node --test tests/subtask-assignees.test.mjs` confere a seleção e os filtros de responsáveis.

- `bash scripts/test-dev-items-sql.sh` verifica anexos, isolamento, confirmação e reabertura em uma base local.

- `bash scripts/test-project-emails-sql.sh` cria um Postgres temporário sem rede e simula o agendador, o Vault e a saída HTTP.
- `node --test tests/project-emails.test.mjs tests/task-notifications.test.mjs` usa um provedor fictício.
- `deno check --no-lock --node-modules-dir=manual supabase/functions/send-project-emails/index.ts` valida a função.
- `npm run typecheck` e `npm run build` validam o aplicativo.

## Ativação exclusiva da Jacoby

1. Confirmar o projeto de destino e o endereço da função em `supabase/ops/enable-project-emails.sql`. Conferir o usuário inscrito e o vínculo com a empresa. Não executar o script em cópias de outros clientes.
2. Conferir a migração de escopo `20261218193000_process_client_access.sql` e instalar as migrações `20261218180000_project_email_notifications.sql` e `20261218203000_process_email_recipients.sql` que faltarem. A fila começa desativada. Registrar somente a assinatura explicitamente autorizada em ambiente privado, com os IDs verificados no banco. Não registrar dados de usuários no repositório. Tarefas antigas não geram avisos retroativos de criação.
3. Confirmar `RESEND_API_KEY` e `BILLING_EMAIL_FROM` já usados pelos boletins. Gerar um segredo aleatório exclusivo de alta entropia (32 bytes ou mais). Guardar o mesmo valor como `PROJECT_EMAIL_CRON_SECRET` nas funções e `project_email_cron_secret` no Vault. Não inserir credenciais no repositório, no texto do cron ou no navegador.
4. Publicar apenas a função `send-project-emails` e a versão compatível do formulário. A função valida o segredo dedicado antes de consultar qualquer registro. Testar em ambiente isolado com caixa controlada. Atualizar os navegadores antes de ativar para que rascunhos sejam identificados.
5. A ativação real requer autorização de envio. Com o cron em UTC, executar separadamente `supabase/ops/enable-project-emails.sql`. A partir daí novos cartões podem gerar e-mails reais. O primeiro resumo inclui os atrasos já existentes.
6. Conferir a contagem em `select state, count(*) from project_mail.jobs group by state` e os dois agendamentos em `cron.job`. A aceitação pelo provedor não comprova chegada à caixa. Em falhas, verificar `last_error` e o provedor antes de repetir um envio. O sistema usa a mesma chave de idempotência nas tentativas de cada mensagem e interrompe após cinco tentativas. Resumos antigos não são reenviados no dia seguinte.

Para pausar a fila e a geração de avisos, executar `update project_mail.settings set enabled=false` no projeto correto. Entregas já em curso podem terminar. Ao reativar, revisar pendências antes de liberar o processamento.

# Changelog / Histórico

Historical tag and commit corrections are documented in [Release history recovery](references/release-recovery.md).

## 3.0.0 — 2026-12-16

### Novo — Specs que investigam e comprovam na mesma rodada

- O Spec QA e o Spec Segurança agora investigam enquanto verificam: cada achado chega até você já testado em uma cópia isolada do código, como comprovado, alarme falso ou inconclusivo. O seu projeto não é alterado.
- Selecione os achados comprovados e use Criar tarefas e copiar prompt. Cada correção leva a causa, os passos que reproduzem o problema e o teste que precisa passar, e o executor e o revisor recebem a mesma prova.
- Rode o Spec QA e o Spec Segurança ao mesmo tempo. Cada um usa agente, pasta e dados próprios, e as correções de um não desatualizam mais o relatório do outro.
- O Spec QA também pode testar em homologação quando você aprova no contrato, com conta de teste e só os registros que você permitir. Produção fica de fora, e o Spec Segurança continua atacando apenas a cópia isolada.
- Os relatórios dos Specs separam o que precisa de correção dos pontos inconclusivos e dos alarmes falsos, cada um com seção, cor e selo próprios.
- Os resultados dos cenários do Spec QA têm um resumo do que falhou, ficou com limitação e foi aprovado, com o que falhou primeiro.
- O botão de fechar das janelas das entidades tem espaço próprio e não cobre mais o relatório.
- Os achados comprovados de um relatório antecipado, do Spec QA ou do Spec Segurança, podem virar correções sem esperar o fim do plano. Você escolhe se as tarefas em aberto, como a publicação, esperam por elas.
- As fases criadas pelos Specs têm contorno pontilhado e o nome do Spec no quadro.
- Todas as barras de rolagem do painel têm a mesma aparência.
- Conferir um plano grande ficou várias vezes mais rápido: cada pasta de projeto e cada programa é consultado uma só vez.
- Criar tarefas e copiar prompt funciona quando centenas de tarefas abertas vão esperar, e o prompt traz só as correções escolhidas.
- Sincronizar um plano não lê mais todos os arquivos de todas as tarefas só para avisar sobre o tamanho.
- Uma tarefa pausada para replanejar pode ser retomada depois que você dispensa esse planejamento ou aceita uma dependência alterada.
- Uma varredura antecipada do Spec Segurança, ou recusar as correções dela, não cancela mais a auditoria final.
- O contrato antecipado de um Spec continua aprovado enquanto tarefas fora da verificação avançam.
- As correções criadas pelos Specs rodam o teste da tarefa ou do projeto de onde vieram.
- O prompt de correção é sempre da execução em que você clicou, mesmo que você abra outra enquanto as tarefas são criadas.
- O nome da execução continua legível no cabeçalho em janelas de largura média.
- No Windows, Ctrl+C fecha o painel iniciado no terminal, e o endereço aparece ali.
- Toda linha da lateral abre o que descreve: o plano, os passos do executor, a revisão, o relatório do Spec ou um resumo do que mudou.
- Ícones no topo do card abrem o plano, os passos do executor e a revisão, com o que foi revisado e como foi comprovado. As fases têm o botão Mostrar plano, e os cards em execução mostram o passo atual do executor.
- Mensagens do motor que ainda saíam em inglês agora seguem o idioma escolhido, e planejar uma fase cedo demais mostra quais tarefas ainda esperam respostas.
- Avisos, um botão no topo do painel, faz o navegador avisar quando uma tarefa espera sua resposta, fica bloqueada, falha ou é reprovada, e quando o plano termina. Clicar no aviso abre a tarefa. O painel precisa ficar aberto em uma aba.
- Ao abrir uma execução grande, o painel diz que está carregando em vez de mostrar um quadro vazio. No celular, a lista de execuções cabe na tela, e caminhos longos não criam mais rolagem lateral no histórico.
- A lateral começa com Precisa de você: as tarefas bloqueadas vêm primeiro, com o motivo e a pergunta, e as que falta discutir ficam agrupadas por fase. O histórico mostra o dia e a hora de cada evento.
- Os botões só com ícone no cabeçalho são quadrados e centralizados, e todas as seções da lateral têm as mesmas margens e terminam na mesma coluna.
- A lista de planos diz quantas tarefas esperam você quando nenhum agente está planejando, executando ou revisando, e toda fase mostra quantas tarefas já estão no prumo.
- Sem atividade medida, Resultados mostra a estimativa de coordenação poupada, as tarefas no prumo e o tempo corrido, em vez de repetir Não aferido.
- No Windows, o painel não para mais quando o aplicativo ou terminal que o religou fecha ou se atualiza.
- O guia explica cada Spec uma vez só, com o funcionamento atual: homologação, produção só para leitura e correções antes de o plano terminar.
- No Windows, o painel não fecha mais sem erro quando o Windows encerra uma janela de console travada.
- As fases do Spec Segurança e do Spec QA mantêm o contorno pontilhado quando o planejamento acrescenta uma tarefa a elas, como uma validação em homologação.
- O botão que cria as correções não desiste mais depois de 30 segundos em planos grandes e avisa com clareza quando nada foi criado.
- O Spec QA e o Spec Segurança escrevem o relatório no seu idioma, com acentos, porque o painel mostra o texto exatamente como foi escrito.
- O Spec Segurança também pode verificar a homologação e, só para leitura, a produção, quando você as cita no contrato: o que a cópia isolada comprova é repetido com segurança na homologação, e a produção só é comparada pela versão publicada.
- O Spec Segurança mostra o resultado das áreas como o Spec QA: os problemas comprovados aparecem como falha, e cada área como verificada ou deixada de fora, com o motivo.
- Perto do fim do plano, o card do Spec e o prompt avisam quando esperar faria a verificação começar com a versão já no ar.
- Abrir uma revisão do Spec QA mostra o ambiente aprovado, a quantidade de cenários e o que ainda está em aberto. Se o arquivo do contrato já existe, a mensagem diz que nada foi salvo e o que fazer.
- Em homologação, o Spec QA desfaz o que o produto permite desfazer e lista no relatório cada registro que ficou.
- Um achado inconclusivo fica em âmbar e mostra o que faltou. O Orquestrador pergunta sobre todas as dúvidas em uma única mensagem, e só esses pontos são verificados de novo, tudo junto; cada um vira comprovado ou alarme falso.
- Enquanto houver um achado inconclusivo, as correções daquele relatório ficam travadas, e o botão ? explica o que resolver primeiro. Você também pode deixar uma dúvida de lado quando ainda não há resposta.
- Os Specs avaliam só os cards no Prumo. A verificação antecipada lista os cards em aberto e recomenda esperar quando algum deles é funcional.

### Novo — Iniciar os Specs pelo quadro

- O Spec QA e o Spec Segurança piscam no quadro desde o começo do plano. Abra o card para ver o que ele faz, escolha entre esperar a entrega terminar e verificar agora, e copie o prompt que o inicia; nada roda antes do seu OK no chat.

### Melhorado — Quadro e relatórios

- Clique em qualquer uma das seis entidades do quadro para ler o que ela faz, quando entra e o que você recebe dela. O painel tem o formato e a cor do card e leva à tarefa em andamento.
- Leia um achado por linha, com o texto na largura toda do painel, e veja no próprio achado a prova, o alarme falso ou o que faltou.
- Veja o número de problemas comprovados de cada gravidade, na cor dela, no topo de cada relatório. Compare os achados um por linha, abra os detalhes pela seta, escolha todos ou por gravidade e crie as tarefas na barra que fica sempre embaixo.
- Rode o Spec QA ou o Spec Segurança de novo no meio do plano, quantas vezes precisar. O cartão avisa quais correções ainda estão em aberto e quais achados sairiam sem virar tarefa.
- Veja em um lugar só o que travou, por quê, qual tarefa resolver primeiro e o que ela segura, e copie a sua resposta para o chat. Busque qualquer tarefa pelo número ou pelo nome, na lupa do cabeçalho ou com a tecla /.
- No Spec Segurança, clique em qualquer classificação sublinhada para aprender o que ela significa. A falha abre com uma frase simples, e uma única seta guarda o restante: o que é, como foi encontrada no seu sistema, o que pode causar e como resolver. O dicionário cobre toda a lista oficial de tipos de falha, os artigos da LGPD e as notas, e funciona sem internet.
- Veja as ligações do Spec QA e do Spec Segurança nas próprias cores, com o fluxo pontilhado enquanto eles investigam ou aguardam correções.
- O card do Orquestrador agora é um octógono, e o contorno de todos os cards tem a mesma espessura em todos os lados.

### Mudou — O que saber ao atualizar

- Relatórios novos exigem a prova de cada achado, e só os comprovados viram correção. Relatórios já registrados, suas tarefas e seus aceites continuam funcionando como antes.

## 2.12.1 — 2026-11-10

- Selecione achados no relatório do Spec Segurança e copie um prompt para propor, com aceite explícito, uma fase de correção no mesmo grafo.
- Abra a tela dividida ao lado do seletor de plano, acompanhe até quatro demandas e ajuste a quantidade de painéis sem sair do modo dividido.
- Acompanhe a revisão da demanda no Spec QA, consulte as evidências e selecione os achados que deseja transformar em correções no mesmo grafo. A entrega permanece concluída até o aceite das correções no chat principal.
- Confira quais arquivos têm escopo concorrente quando `done` exige nova validação. Use o comando `validate` para selecionar o diretório da verificação.
- Dê tempo para o npm localizar a instalação global quando sua inicialização estiver lenta.

- Mantenha cards e eventos no espaço e na execução selecionados. Mostre a revisão atual, as etapas dispensadas e as dependências aceitas pelo usuário mesmo com histórico incompleto.
- Preserve as rodadas e os tempos de atividade ao trocar de revisor. Atribua tempo e consumo somente aos papéis que atuaram e sugira o comando de planejamento individual aplicável.
- Mostre o parecer vigente e a decisão de conclusão do usuário no resumo da auditoria. Preserve as tarefas de correção já criadas a partir de um relatório concluído.
- Preserve a recuperação após uma parada recusada do dashboard, repare instalações globais incompletas e informe pendências de ativação e conflitos nas instruções.
- Respeite o idioma solicitado no dashboard, reconheça o comando de instalação documentado para o Kiro e identifique o mesmo espaço do Windows quando a capitalização do caminho variar.
- Preserve o texto de negócio na renumeração, reconheça formatos numéricos C# com provedor de cultura, distinga caminhos de cobertura com sufixos iguais e esclareça as instruções de dispensa e recuperação.

- Mostre o Hacker ético ao lado do Orquestrador, com o estado da auditoria, explicação acessível e uma entidade própria no guia.
- Adicione auditorias independentes de segurança e fases de correção opcionais, com achados classificados por CVSS e limitações explícitas quando não houver evidência segura disponível.
- Mostre a execução selecionada, o local do estado e a descoberta aprovada da fase nos contratos; use o projeto da tarefa nas instruções ao revisor.
- Exija evidência independente de escopo ao validar escopos medidos vazios em outro repositório Git, preservando tentativas legadas.
- Avise sem bloquear quando tarefas paralelas compartilham o projeto de validação e consolide as sugestões do PO First após o término das atividades relacionadas em segundo plano.
- Evite instrumentação redundante de cobertura nos testes de atualização histórica, preservando todas as versões publicadas, combinações de plataformas e a exigência de cobertura de 100%.

## 2.11.12 — 2026-11-05

- Explique qual comando de revisão aceita --agent e aponte o último passo do review-progress para validate --evidence.
- Mostre uma condição de tempo informativa e opcional por tarefa em ready e status, sem alterar o contrato da tarefa.

## 2.11.11 — 2026-11-04

- Esclareça o workspace, a seleção da execução e o local de armazenamento; mostre revisões reprovadas e tarefas dependentes liberadas ao pular uma tarefa.
- Avise sobre evidência sem arquivo e linha somente em afirmações sobre código explicitamente marcadas, sem bloquear critérios sem marcação.
- Reorganize e renumere fases com prévia e confirmação explícita, preservando histórico, aprovações e recuperação atômica.
- Recuse identificadores de tarefas que colidam com aliases históricos e informe divergências da fonte preservadas na sincronização do plano.
- Valide o JSON temporário antes da ativação e preserve o estado existente quando a gravação falhar.
- Explique escopos touches ausentes, inválidos e inseguros; liste todos os pares de recursos e caminhos em conflito.
- Mostre um resumo compacto do estado das tarefas e descrições de comandos sem interferir na saída detalhada de autorização.

## 2.11.10 — 2026-10-26

- Mostre as branches Git e os hashes inicial e atual dos arquivos nas recusas de escopo, sem tratar a mudança de branch como prova de autoria.
- Mantenha o histórico de discussões disponível após salvar, evitando avisos indevidos de replanejamento quando outra tarefa da fase inicia uma nova discussão.
- Informe em conjunto a evidência e o diretório absoluto ausentes na validação, preservando os bloqueios existentes de revisão e perguntas pendentes.

## 2.11.9 — 2026-10-24

- Vincule a validação à entrega inspecionada pelo revisor independente. Conteúdo idêntico após checkout preserva a revisão; conteúdo alterado exige nova revisão, mantendo a recuperação legada, o histórico e os controles de escopo.
- Mostre o passo de execução, a faixa válida de índices e os commits Git inicial e atual nos diagnósticos. Commits, isoladamente, não comprovam autoria de alterações.
- Apresente comandos, tipos e prazos de validação no início do contrato completo e esclareça o ambiente em que validate --ok executa os comandos aprovados.
- Identifique rodadas inválidas de perguntas pelo campo e tipo. Em falhas de validação, preserve o resumo enviado pelo revisor junto ao motivo registrado pelo motor.
- Documente a atribuição de alterações concorrentes registradas sem dispensar o escopo da tarefa nem a aprovação independente.
- Balanceie o CI pelos tempos observados, reutilize um pacote candidato verificado e gere HTML somente após consolidar os contadores JSON. Preserve todos os testes, versões publicadas e as seis combinações de sistema e Node.js, com cobertura de 100% por arquivo.

## 2.11.8 — 2026-10-23

- Reconcilie o aceite individual com a pendência correspondente da fase, validando tarefa, rodada e digest do contrato vigente. Preserve as confirmações ainda exigidas das demais tarefas e os bloqueios para aceites ausentes ou obsoletos.
- Recupere confirmações individuais já registradas pelo comando público `finish-discussion`, sem duplicar efeitos, reativar tarefas concluídas ou alterar pausas, modo de operação e autorização de execução.
- Apresente `Prumo <versão> + PO First` na ajuda, informe o endereço do dashboard e use os nomes de apresentação dos ambientes na instalação e atualização.

## 2.11.7 — 2026-10-22

- Mantenha os controles de agentes e ao vivo alinhados em janelas compactas, com o formulário inteiramente visível. Em larguras de até 900 px, a lateral aberta sobrepõe o grafo para preservar sua largura.
- Apresente o resultado de cada etapa do `prumo update`, sem percentuais artificiais. Adapte os rótulos à largura do terminal e use linhas estáticas quando a saída for redirecionada.
- Não anuncie um aplicativo apenas por uma configuração vazia ou comentada. Preserve a descoberta e o reparo das instalações existentes do Prumo.

## 2.11.6 — 2026-10-22

- Separe propostas do planejador de respostas do usuário e informe a origem das respostas, preservando registros legados. Descreva entregas externas sem ampliar autorização de escrita.
- Mostre passos sem registro na tentativa atual e permita relato retroativo pelo executor durante a revisão, sem alterar o revisor ou a aprovação.
- Inclua notas, decisões do planejamento e resoluções de perguntas na consulta do contrato, sem alterar contratos nem aceites automaticamente.
- Informe a nova ordem de fases na sincronização, exija dependências explícitas coerentes e preserve fases com histórico de execução e os controles de invalidação.

## 2.11.5 — 2026-10-21

- Confirme a renumeração somente após a ativação no disco, com os caminhos do backup e do plano ativo. Reconheça interrupções e permita retomar a preparação ou confirmar uma troca já aplicada sem repeti-la.
- Libere a trava da execução antes de limpar seus arquivos, preservando a identificação do dono em falhas de limpeza. Notas, progresso e registros de atividade aguardam até 30 segundos; travas sem dono verificável continuam protegidas.
- Preserve a instrumentação de cobertura nos testes de recuperação de travas, para consolidar corretamente os caminhos exercitados sem reduzir os limites exigidos.

## 2.11.4 — 2026-10-21

- Renumere tarefas em execuções antigas sem tratar tentativas históricas encerradas ou substituídas como trabalho ativo. A prévia informa os bloqueios reais sem gravar alterações, e as recusas identificam a tarefa, tentativa ou rodada envolvida.
- Preserve contratos de tarefas concluídas ao renumerar, evitando exigir uma sincronização que não altera esses contratos. Mudanças reais em tarefas abertas, dependências ou configuração continuam exigindo sincronização.
- Repare tentativas históricas somente em uma migração explícita, com evidência de encerramento, backup e registro de auditoria, preservando aprovações e a validade dos escopos atuais e obsoletos.
- Reutilize os contextos de planejamento durante a renumeração para evitar cálculos repetidos em execuções grandes, preservando a inspeção completa e os vínculos de aprovação.

## 2.11.3 — 2026-10-20

- Renumere tarefas com `renumber-tasks --map`, incluindo trocas e ciclos, usando prévia sem gravações e confirmação explícita. Preserve tentativas, resultados, decisões, autorizações e vínculos atuais; recuse trabalho aberto, identificadores removidos e evidência arquivada indisponível. Prepare backups, plano e eventos versionados antes da troca atômica do estado, sem tornar válido um contrato já obsoleto.
- Reconheça atividades já encerradas em `activity-stop`, informando horário e comando de encerramento sem duplicar registros nem aceitar agentes incorretos.
- Identifique comando, PID e horário do dono de uma trava, preserve travas de processos vivos e recupere as de processos comprovadamente encerrados. Registros de atividade aguardam até 15 segundos.
- Inclua o módulo de renumeração nas skills instaladas, para que o motor e o dashboard continuem funcionando fora do checkout em todos os harnesses suportados.

## 2.11.2 — 2026-10-19

- Reconheça formatos numéricos nas chamadas de formatação C# aceitas e em strings interpoladas sem confundi-los com identificadores de fase. Preserve a recusa de identificadores reais, nomes de arquivos e padrões explícitos.
- Liste novamente arquivos criados durante a limpeza dos testes isolados de atualização histórica, evitando falhas transitórias de diretório não vazio sem ocultar erros de limpeza nem alterar os limites de tentativas e as validações de caminhos temporários.

## 2.11.1 — 2026-10-16

- Restaure a porta padrão 4949 no dashboard, mantendo --port e o nome de host prumo.localhost, por correspondência exata e com as checagens de porta, origem e token.
- Migre de volta para a 4949 as instalações com o dashboard registrado na porta 4950 (versão 2.11.0) em update, dashboard enable e no reparo do reinício, parando o dashboard da 4950 somente quando o comando comprova que é o processo gerenciado do Prumo, sem encerrar processos alheios.
- Indique, após um validate reprovado, os próximos comandos (fail e depois retry; com --confirmed-by-user na autorização manual), sem alterar o estado da tarefa nem consumir tentativa.
- Explique, na recusa de validate por escopo, que a alteração pode pertencer a outra tarefa ou ser absorvida em uma nova tentativa e que --force não se aplica ao escopo; a regra de escopo não mudou.
- Liste, na recusa de decideBy inválido em openQuestions do plano da tarefa, os valores aceitos (executor, user-now, beforeTask e beforePhase), e documente que são os únicos válidos.
- Mostre no dashboard um aviso discreto e encerre o carregamento quando a execução selecionada não é encontrada (404 em /api/state), em vez de ficar em silêncio.
- Recrie o dashboard pelo lançador de inicialização após uma saída inesperada, com espera progressiva (1 s a 30 s) e no máximo 5 reinícios em 10 minutos, registrando cada reinício e o limite em dashboard logs; não recrie após saída limpa, dashboard disable, pedido de disable, restart ou parada para atualização, porta já atendida ou limite atingido. dashboard status mostra "caiu às HH:MM com código X" quando a última saída do processo foi uma queda.

## 2.11.0 — 2026-10-15

- Aceite em sync-plan tarefas novas em fase declarada sem nenhuma tarefa (fase placeholder) com a próxima numeração global (T12, T13...), como numa fase acrescentada no fim, inclusive quando a fase vazia vem antes de outra já preenchida; fases com tarefas continuam exigindo sufixo vinculado ao pai, e identificadores removidos não são reutilizados.
- Indique na recusa do validate, em execuções com planejamento por fase, a sequência que de fato funciona após alterar um critério: pause-replanning, discussão e planejamento da tarefa, aceite do contrato alterado e unblock, preservando a tentativa e a revisão independente.
- Avise em init e sync-plan quando uma validação roda em outro repositório Git, mesmo sem touches, e sugira declarar project sem recusar o plano.
- Avise em init e sync-plan quando a primeira palavra de um comando de validação não é executável no PATH, comando interno do shell nem caminho existente, sem recusar o plano nem alterar contratos concluídos.
- Passe a usar a porta padrão 4950 no dashboard, mantendo --port, e aceite o nome de host prumo.localhost, por correspondência exata e com a checagem de porta, no controle do limite de agentes.
- Migre instalações com o dashboard registrado na porta 4949 em update, dashboard enable e no reparo do reinício, regravando o registro e parando o dashboard anterior somente quando o comando comprova que é o processo gerenciado do Prumo, sem encerrar processos alheios.
- Informe em status, enable e restart que http://prumo.localhost:4950 também funciona no Chrome, Edge e Firefox sem editar o arquivo hosts, e que um dashboard anterior ainda ativo na porta 4949 será migrado; o navegador continua abrindo localhost.

## 2.10.0 — 2026-10-15

- Remova tarefas pendentes elegíveis com sync-plan --remove e --reason, confira as alterações com --dry-run e preserve os registros completos e os identificadores reservados no histórico de remoções.
- Recuse a remoção de tarefas com evidências de execução, contratos dependentes, rodadas ativas ou perguntas determinantes sem resposta.
- Reconfirme somente as tarefas afetadas por mudanças de contrato e preserve planos de tarefas não alteradas, aceites exatos e registros históricos.
- Preserve a dispensa explícita de planejamento em mudanças compatíveis dos comandos de validação e exija respostas às perguntas devidas da fase antes de encerrar o planejamento.
- Recupere o mesmo contexto da discussão aberta e permita sua dispensa explícita durante pausas internas de replanejamento, sem substituir a tentativa ativa.
- Impeça que o planejamento da fase substitua planos vinculados a tentativas ativas de execução ou revisão, preservando novas tentativas corretivas legítimas.
- Mantenha estáveis as impressões digitais do escopo revisado ao fazer commit de arquivos inalterados, preserve a compatibilidade com impressões antigas e exclua tarefas encerradas dos conflitos ativos de escrita.
- Diferencie evidências de validação com falha de aprovação e repita avisos quando a validação ocorrer em um repositório diferente do escopo aprovado.
- Avise sobre textos de inspeção usados como comandos de shell e explique como revisores registram observações sem tratar progresso como aprovação independente.

## 2.9.10 — 2026-10-14

- Preserve a tentativa ativa e o planejamento da fase em alterações compatíveis dos comandos de validação, mantendo o histórico do contrato e os controles de autorização
- Identifique as tarefas afetadas por mudanças de contrato sem tratar rodadas históricas concluídas da fase como trabalho pendente
- Vincule os critérios relatados na revisão à entrega atual e arquive relatos anteriores quando ela mudar; progresso continua distinto de inspeção e aprovação
- Inclua o contexto de armazenamento do fluxo selecionado nos comandos de progresso para que funcionem em terminais separados
- Avise quando tarefas em execução ganharem dependências não concluídas, sem pausar tarefas nem liberar seus recursos automaticamente
- Explique os estados de retorno de bloqueios, decisões pendentes, sintaxe de validação e ajuda dos comandos, preservando a revisão independente e a compatibilidade com parsers antigos

## 2.9.9 — 2026-10-14

- Aguarde a prontidão do dashboard durante o login e confirme a ocupação da porta antes de iniciar outro processo, preservando a verificação de posse e um prazo total limitado.
- Grave erros e encerramentos do processo do dashboard em logs persistentes para permitir diagnóstico após uma queda.
- Use bordas brancas nos menus do cabeçalho, feche-os ao clicar fora e mantenha somente um aberto por vez.
- Informe os alvos ativos e os que aguardam vaga quando uma discussão é encerrada com um artefato incompatível, preservando as ondas e o histórico.
- Numere os critérios de revisão, informe os passos pendentes e ofereça ajuda somente leitura, mantendo autorização e revisão independente.
- Tolere falhas temporárias no download dos testes de atualização, sem omitir versões publicadas nem enfraquecer as verificações de integridade.

## 2.9.8 — 2026-10-13

- Mostre fases concluídas sem animações de atividade, mesmo com rodadas históricas de discussão ou planejamento, preservando seus registros.
- Aguarde a confirmação de desligamento do dashboard de teste isolado e preserve o erro original da atualização quando a limpeza também falhar.

## 2.9.7 — 2026-10-13

- Remova a tarefa pulada das confirmações de contrato pendentes da fase e encerre discussões sem alvos ativos, preservando o histórico e o registro de auditoria.
- Mantenha a discussão aberta para os alvos restantes sem dispensar seus requisitos de aceite, autorização ou revisão independente.

## 2.9.6 — 2026-10-13

- Identifique as tarefas legadas afetadas ao recusar propostas de contrato e informe o caminho de sincronização sem contornar os controles existentes.
- Esclareça que tarefas novas aceitam propostas, preservando histórico, backups e requisitos de autorização de execução e revisão independente.

## 2.9.5 — 2026-10-12

- Capture binários grandes em blocos, sem recusa pelo tamanho, registrando identidade, tamanho e hash; preserve a recusa de caminhos inseguros e alterações durante a captura, sem tratar a impressão digital como aprovação funcional.
- Mantenha a conferência de escopo com memória limitada e preserve seus hashes históricos, a revisão independente e a recusa de alterações após a validação.
- Apresente o contrato candidato completo e receba um único aceite com `sync-plan --propose` e `show-contract --full`, sem liberar execução antes da confirmação exata nem reaproveitar respostas antigas em rodadas novas.
- Preserve a tentativa ativa ao retomar o replanejamento e exija novo aceite somente quando o contrato apresentado mudar.
- Oriente as futuras alterações do repositório a preservar compatibilidade e evitar configurações, restrições e etapas genéricas que impeçam trabalho legítimo sem risco concreto.

## 2.9.4 — 2026-10-12

- Preserve o estado de retorno do replanejamento após uma decisão externa respondida, para que encerrar a discussão não produza um bloqueio sem informações de retomada.
- Ofereça recuperação fundamentada no histórico para esse bloqueio, com backup e preservação da tentativa, sem responder decisões pendentes nem aprovar tarefas automaticamente.
- Capture evidências explícitas de repositórios Git aninhados, incluindo alterações e limitações, mantendo controles de escopo e revisão independente antes da conclusão.
- Compare a identidade real dos diretórios no Windows, aceitando aliases curtos e diferenças de caixa do mesmo repositório sem aceitar um repositório pai como cobertura.

## 2.9.3 — 2026-10-11

- Exija que planejamento, execução e revisão considerem condições operacionais materiais já conhecidas e comprovem o caminho usado pela pessoa com dados representativos e justificados.
- Reprove amostras pequenas que não cubram riscos conhecidos, mesmo com testes aprovados, e preserve validação proporcional para correções delimitadas de baixo risco.
- Informe as condições comprovadas e as limitações em vez de tratar tarefas concluídas ou contagens de testes como garantia geral.
- Apresente no README os dez harnesses compatíveis já mostrados no guia, com acesso direto à documentação e à invocação da skill.
- Unifique as regras do fluxo do Prumo em inglês, com respostas no idioma do usuário; mantenha o PO First no idioma configurado da instalação, preserve README e interface traduzidos e retire as cópias antigas com backup recuperável.

## 2.9.2 — 2026-10-10

- Explore o limite de agentes simultâneos em uma demonstração própria do dashboard no guia, com limite editável e checkbox para aplicar a todos os fluxos.
- Mantenha as alterações do guia isoladas dos fluxos reais e preserve o padrão de 3 agentes nas novas instalações.
- Remova o fundo preto do favicon preservando o símbolo facetado do Prumo.
- Verifique a conclusão do guia e as atualizações visuais atrasadas após o fechamento, sem reduzir os requisitos de cobertura.

## 2.9.1 — 2026-10-10

- Inicie tarefas aprovadas sem Git quando o escopo incluir arquivos locais e destinos externos, mantendo os caminhos externos no contrato.
- Exija evidência de escopo do revisor independente para destinos externos, com ou sem Git, preservando a recusa de caminhos inseguros nas entregas.
- Preserve a contagem de artefatos do planejamento concluído ao bloquear uma tarefa e retome com o plano aprovado existente.
- Mantenha o planejamento aberto vinculado à discussão aprovada ao bloquear uma tarefa, preservando o histórico concluído da discussão e os planos já recebidos das outras tarefas.
- Use o símbolo facetado do Prumo no dashboard e no guia, com favicon arredondado e fundo de contraste.

## 2.9.0 — 2026-10-09

- Instale o Prumo e o PO First nos perfis do Hermes Agent e workspaces do OpenClaw, preservando instruções pessoais, modelos e credenciais.
- Mantenha o workspace configurado do OpenClaw ao atualizar de outro diretório e informe o workspace explicitamente para configurações JSON5.
- Documente planejamento nativo, invocação da skill, delegação e requisitos de sandbox das duas integrações.
- Mostre dez harnesses em cinco colunas nas telas largas e adapte o layout às janelas menores.
- Use logos oficiais do Hermes e OpenClaw com a paleta do Prumo, preserve os detalhes e remova o fundo residual do Hermes.
- Mantenha o guia aberto na mesma etapa e posição de rolagem ao abrir documentação em outra aba; os controles explícitos de saída continuam funcionando.

## 2.8.0 — 2026-10-09

- Abra o card do orquestrador para entender discussão, decisões e delegação, com sua atividade atual exibida ao vivo.
- Conecte planejamento, execução e revisão com linhas escuras da cor de cada papel e energia tracejada rápida somente para os papéis ativos.
- Mostre o tempo corrido da fase separado do trabalho ativo aferido e mantenha os status das tarefas em maiúsculas nos dois idiomas.
- Mantenha o planejador inativo quando uma fase de planejamento não tiver tarefas sendo planejadas e simplifique o nome Grok no guia.

## 2.7.1 — 2026-10-08

- Reaproveite explicitamente um artefato antigo de planejamento de fase somente quando contrato da tarefa, dependências e decisões materiais da discussão permanecerem iguais; preserve o arquivo original e registre seu vínculo anterior.
- Encurte os nomes dos jobs do CI preservando plataforma, versão do Node e identificação do lote, todos os jobs e os limites de cobertura consolidada.

## 2.7.0 — 2026-10-08

- Vincule cada tarefa ao projeto aprovado e confira evidências de entrega entre repositórios sem alterar o projeto padrão.
- Exija variáveis de ambiente declaradas antes da execução e validação, e confira a evidência independente de escopo antes de executar checagens.
- Arquive descobertas de discussões concluídas com referências recuperáveis e mostre rodadas de fase sem descartar decisões históricas.
- Exija confirmação explícita antes de mudanças na descrição invalidarem rodadas concluídas de discussão ou planejamento.
- Identifique tarefa, artefato e pergunta nos erros de prazo do planejamento e avise quando uma pergunta já aponta para a própria tarefa.
- Separe a duração corrida da etapa do trabalho ativo aferido dos agentes e mostre o comando de início antes do disparo do executor.
- Mostre resumos de validação registrados, prévias limitadas de evidência e recibos de escopo, e detecte diferenças de conteúdo entre motor e dashboard.
- Inclua dependências do histórico de discussão nos pacotes instalados e preserve consultas de planejamento legado e diagnósticos de migração adiada.
- Esclareça plataforma, versão do Node e nomes dos lotes preservando todos os jobs de teste e os limites de cobertura consolidada.

## 2.6.1 — 2026-10-08

- Abra o board no navegador padrão após a instalação global ou `prumo install` iniciar o dashboard com sucesso, em Windows, Linux e macOS.
- Preserve a prévia e a preferência de manter o dashboard desabilitado sem abrir abas; se o navegador estiver indisponível, conclua a instalação e informe o endereço para acesso manual.
- Inicie o navegador fora da pasta de instalação para não mantê-la ocupada no Windows.
- Isole a abertura do navegador nos testes históricos de atualização, preservando todas as versões, a matriz de plataformas e a exigência de cobertura.

## 2.6.0 — 2026-10-08

- Confira nomes de entregas e linhas novas para identificadores de tarefa, fase e execução antes da revisão independente, com exceções explícitas limitadas.
- Verifique a procedência numérica declarada contra fontes JSON aprovadas e invalide recibos quando suas evidências mudarem.
- Gere briefings do executor e revisor a partir do contrato persistido, entregas das dependências, recibos de validação e última reprovação.
- Registre preferências de modelo e esforço por papel e os metadados informados no disparo, sem alterar contratos, autorização ou agentes existentes.
- Pause e retome explicitamente uma execução preservando estados, filas, bloqueios e histórico; a pausa não encerra processos externos do harness.
- Registre consumo opcional de tokens e ferramentas com recibos idempotentes e totais por tarefa e execução, identificados como dados informados.
- Mostre a duração registrada das etapas separada do trabalho ativo aferido e conte etapas sobrepostas uma única vez no relógio ao vivo.
- Atualize o relógio ao vivo a cada segundo sem requisições extras e normalize numeração duplicada nos passos de execução importados.
- Selecione execuções com -r ou PRUMO_RUN e mostre tentativas e checagens disponíveis quando faltarem argumentos em show-check.
- Mantenha o diagnóstico opcional de filtros de shell agnóstico e silencioso sem evidências, e atualize apenas harnesses instalados e detectados.
- Instale o Prumo e as instruções PO First gerenciadas no Antigravity, OpenCode, Grok Build e GitHub Copilot CLI e VS Code, preservando a configuração pessoal.
- Use logos oficiais com cores consistentes no guia, preserve o detalhe cinza do OpenCode e explique o planejamento nativo e a invocação da skill por versão.
- Distribua os testes Windows e cenários históricos de atualização entre lotes, preservando Windows, Linux e macOS com Node.js 22 e 24 e cobertura consolidada de 100%.
- Preserve planos existentes, dependências, tentativas, autorização e evidências históricas durante a atualização.

## 2.5.1 — 2026-10-07

- Preserve o tempo de trabalho anterior ao primeiro checkpoint e o acumulado entre discussão, planejamento, execução e revisão, sem reiniciar o relógio ao mudar de tarefa.
- Conte períodos paralelos uma única vez no tempo do projeto, mantendo as métricas individuais dos agentes e respeitando pausas.
- Mantenha o último relógio exibido durante falhas temporárias na leitura do histórico ou indisponibilidade do servidor.

## 2.5.0 — 2026-10-06

- Agrupe pendências e liberações nos filtros do board e nos detalhes da tarefa, preservando as cores de status; ofereça um exemplo do guia no seletor sem planos reais, removido automaticamente no primeiro plano.
- Abra todo o histórico de alterações pela versão no rodapé do dashboard, em inglês ou pt-BR conforme o idioma selecionado.
- Declare o escopo de escrita nos contratos novos: caminhos investigados, somente leitura ou escopo ainda desconhecido, preservando a leitura e execução dos contratos antigos.
- Confira a entrega contra o escopo aprovado a partir de uma referência anterior à execução; alterações fora dele precisam ser resolvidas antes da aprovação independente.
- Explique no dashboard as condições de prontidão e os impedimentos para executar, sem substituir as etapas de discussão, planejamento e revisão.
- Declare recursos compartilhados para considerar conflitos de escrita além dos arquivos.
- Use termos como funcionalidades, etapas e alterações nas confirmações da skill, conforme o contexto da solicitação.
- Some no relógio ao vivo o tempo de discussão, planejamento, execução e revisão de cada agente, incluindo planejamentos sem checkpoints e respeitando pausas explícitas; atividades simultâneas acumulam seus tempos individuais.
- Impeça discussão, planejamento, execução e revisão de tarefas com bloqueio externo até `unblock`; retire esses alvos das rodadas de fase sem exigir artefatos e preserve a pausa interna `pause-replanning`.
- Compartilhe `maxAgents` entre os quatro papéis, com padrão 3, agentes registrados por tarefa e fila para excedentes. O board permite ajustar o limite sem reiniciar, com histórico da alteração.

## 2.4.8 — 2026-10-05

- Centralize o comando de atualização, ofereça cópia com confirmação acessível e destaque o botão de fechar em amarelo.
- Preserve o escopo do planejamento antes da primeira tentativa, permitindo consultar tarefas com inspeção manual pendente sem criar execução nem alterar histórico, dependências ou revisão.
- Consulte a versão estável do npm ao abrir o dashboard e exiba um aviso de nova atualização em inglês ou pt-BR, com instruções para executar `prumo update` manualmente no terminal. Falhas na consulta não interrompem o plano.

## 2.4.7 — 2026-10-05

- Aguarde por até 30 segundos a prontidão de uma inicialização fria no Windows, sem aprovar um dashboard indisponível, e preserve diagnósticos de falhas da integração no CI.
- Ilustre os READMEs com capturas do guia integrado usando um plano fictício.
- Sincronize as barrinhas de atividade dos agentes, entidades e cards no mesmo ciclo, inclusive quando um novo agente aparece.
- Liste planos em andamento antes dos parados, preservando a ordem dentro de cada grupo e a seleção atual.
- Mostre os IDs atuais ao abrir uma discussão de fase e liste os alvos esperados e recebidos ao recusar uma descoberta incompatível, sem alterar o estado da rodada.
- Exija que novas derivações com letras permaneçam na fase original da tarefa-base, sem permitir mover a base para contornar a regra.
- Preserve registros históricos inalterados e permita corrigir a fase das derivações antigas.
- Mantenha identificadores completos nos cards, inclusive quando o texto do status ocupa mais espaço.
- Use a cor do estado da tarefa referenciada nos vínculos de dependência e liberação, sem símbolos adicionais e preservando navegação e acessibilidade.

## 2.4.6 — 2026-10-05

- Estenda a aresta final da pipeline por toda a altura dos cards da última fase.
- Ajuste a altura de agentes ativos ao conteúdo exibido, sem reservar espaço vazio.
- Permita abrir os detalhes completos por qualquer item da jornada, com mouse ou teclado, inclusive sem parecer ou motivo.
- Mostre reprovações concluídas em vermelho e agrupe-as com falhas no resumo, sem confundir validações provisórias ou revisões retomadas com uma reprovação concluída.
- Preserve o fluxo persistido de correção e nova validação na mesma tentativa.

## 2.4.5 — 2026-10-04

- Mantenha planos em andamento quando houver discussão, planejamento, execução ou revisão disponível, usando a cor da etapa correspondente.
- Diferencie bloqueios e falhas da espera por dependências e preserve a ausência de informação nos registros antigos.
- Valide as notas da versão atual sem exigir títulos de uma versão anterior, mantendo as verificações históricas.

## 2.4.4 — 2026-10-04

- Use os intervalos de atividade registrados nos relógios individuais, inclusive no planejamento de fase, preservando a indicação de tempo não aferido quando não houver registros.
- Conte atividades simultâneas uma única vez no relógio ao vivo, preservando os totais individuais dos agentes.
- Permita abrir o parecer e a evidência completos ao clicar no texto da jornada.
- Distribua igualmente o espaço restante da lateral entre as listas com conteúdo, respeitando a altura mínima legível.

## 2.4.3 — 2026-10-04

- Mostre todas as tarefas disponíveis e padronize as setas dos controles da lateral.
- Permita recolher as quatro seções independentemente e redistribua o espaço mantendo altura legível, mensagens vazias e rolagem visível.
- Corrija a preparação dos cenários de atualização das versões publicadas com IDs canônicos, preservando os registros históricos.
- Atualize a action de download dos relatórios de cobertura para Node.js 24.

## 2.4.2 — 2026-10-03

- Organize os controles do guia com espaçamento entre navegação e saída; permita navegar da entidade ativa à primeira tarefa do planejador, executor ou revisor.
- Recolha o resumo com animação, título e seta consistentes; destaque o resumo nos cards e use o tempo de atividade aferida no histórico de eventos.
- Ordene tarefas numericamente dentro de cada fase, seguidas das correções com letras; exija identificadores sequenciais em novos planos e preserve a leitura dos antigos.
- Preserve dependências, recibos históricos e a validade dos contratos ao padronizar explicitamente identificadores legados.
- Exija resumos escritos para tarefas novas sincronizadas e diferencie o título curto do resultado esperado no resumo.
- Explique contratos concluídos preservados sem sugerir uma sincronização que não os atualiza; verifique caminhos na pasta do projeto e reconheça caminhos equivalentes da central no macOS.
- Encaminhe dúvidas à rodada de discussão registrada e preserve respostas fornecidas anteriormente pelo usuário.
- Verifique os três sistemas operacionais com Node 22 e 24 e cobertura consolidada de 100% dos caminhos elegíveis; tolere falhas temporárias de download sem ocultar falhas de migração ou integridade.

## 2.4.1 — 2026-10-03

- Mostre primeiro as notas da versão mais recente, mantendo todas as versões intermediárias da atualização em ordem decrescente.
- Diferencie tarefas no prumo e tarefas em discussão, planejamento, execução ou revisão na barra do dashboard e do guia; atividade não aumenta o percentual concluído.
- Mostre o tempo decorrido desde a criação do plano no histórico de eventos e preserve a data e a hora completas ao passar o mouse, incluindo execuções com mais de 24 horas.

## 2.4.0 — 2026-10-02

- Pare o dashboard comprovadamente pertencente à instalação e aguarde a liberação da porta antes de substituir a CLI ou os arquivos dos harnesses, evitando atualizar com o serviço antigo em execução.
- Restaure o dashboard se a instalação falhar, preserve a preferência de inicialização e mantenha a atualização pendente para uma nova tentativa.
- Preserve processos alheios e recuse a atualização quando não for possível confirmar ou encerrar o dashboard com segurança.
- Reconheça argumentos equivalentes no Windows mesmo quando as aspas diferem, mantendo a comprovação do executável, do script e das opções antes de encerrar um processo.
- Instale o pacote local verificado da CLI sem nova busca no registro e restaure o pacote anterior se a substituição falhar.
- Restaure links gerenciados no Windows sem alterar os destinos e rejeite referências herdadas que não representam tarefas ou fases existentes.
- Meça a cobertura com c8 e consolide caminhos exclusivos de Windows, Linux e macOS; acrescente contraprovas de recuperação, preservação e comandos públicos.
- Rejeite valores de versão malformados nos pacotes, nos marcadores de instalação e na recuperação por backup, preservando os arquivos originais.
- Preserve identificadores legítimos de tarefas nas respostas do dashboard sem tratar propriedades herdadas como tarefas.
- Valide planos sincronizados pelo modo de planejamento da execução existente, recusando alterações incompatíveis sem modificar estado ou histórico.
- Priorize o arquivo informado em sync-plan para sincronizar planos legados com nomes humanos e sem caminho de origem armazenado.
- Mostre os indicadores de estado à direita, com animação sincronizada e espaçamento consistente nos planos e no cabeçalho ao vivo.
- Mostre as tarefas visíveis e o total dentro do controle de filtros; mantenha os menus de planos e filtros mutuamente exclusivos.
- Mantenha a navegação manual da pipeline na vertical e compartilhe os controles e visuais atualizados com o guia.
- Rejeite relatórios vazios que apresentariam cobertura completa sem instruções medidas e preserve a identidade dos fontes ao combinar subprocessos.

## 2.3.1 — 2026-10-01

- Return the valid-task summary to the board footer in the dashboard and guide while excluding skipped tasks.
- Start the dashboard directly on Windows and record its PID to verify process ownership while preserving startup at login.
- Check startup readiness without binding the dashboard port, preventing the probe from competing with the new server.
- Run Windows integrations without concurrent test files and verify packaged installation with the actual dashboard launcher arguments.
- Avoid redrawing unchanged inactive plans, pause polling and animations in hidden tabs, and preserve live clocks and the dashboard's visual identity.

## 2.3.0 — 2026-09-30

- Inicie o dashboard diretamente pelo comando no Windows para registrar seu PID e confirmar a identidade do processo; preserve o registro de inicialização no próximo login.
- Instale Prumo separado do graph-foreman, sem importar automaticamente seus planos. Copie dados de versões antigas comprovadas do Prumo sem apagar a pasta original; a reversão da instalação preserva as runs copiadas.
- Mostre No Prumo nos estados concluídos e No prumo em amarelo nos indicadores, barras e legenda dos resultados.
- Preserve os totais de tarefas válidas, excluindo as puladas, e conte somente comandos de Planejamento, Execução e Revisão na estimativa de coordenação manual.
- Uniformize os estados, as cores e os spinners sincronizados no dashboard e nas demonstrações interativas do guia.
- Suavize a navegação até tarefas e fases sem a piscada dupla ao abrir o card.
- Organize o guia em Visão geral, Entidades, Dashboard, Resultados e Como usar, com destaques completos e controles flutuantes alinhados.
- Oriente a criação e aprovação do plano no ambiente de programação antes de invocar a skill Prumo.

## 2.2.1 — 2026-09-30

- Mantenha todos os estados visíveis no resumo, mesmo zerados, e apresente Pronto para revisar entre o STOP do Executor e o despacho do Revisor.
- Uniformize o tamanho das bolinhas e mostre as cores dos agentes ativos em todas as fases simultâneas, com spinners sincronizados ao redor.
- Evite recarregar as demonstrações a cada avanço do guia e preserve o destino mais recente durante navegação rápida, com transições suaves.
- Confira o acesso ao modo de planejamento nas fontes oficiais dos quatro ambientes; no Kiro, selecione Plan no seletor de agente.
- Aplique PO First aos quatro ambientes para confirmar o entendimento de novos pedidos com três ou mais mudanças, sem reconfirmar escopo aprovado.
- Mostre somente concluídas sobre tarefas válidas no resumo lateral e no board: 13 concluídas e uma pulada mostram `13/13`.
- Exclua tarefas puladas do denominador e mantenha os totais do plano quando um filtro estiver ativo, em todas as densidades do board.
- Destaque a Economia estimada com seu tempo e a indicação de cálculo baseado na coordenação manual.
- Exiba Discussão, Planejamento, Execução e Revisão nessa ordem, com as cores dos estados.
- Separe despacho de atividade: somente START/STOP explícitos medem novas rodadas; registros antigos insuficientes continuam não aferidos.
- Compare Sem prumo e Com prumo na mesma escala, distinguindo a parcela estimada pelo tracejado sem duplicar a economia aferida.
- Preserve a lista de comandos expandida durante atualizações e substitua a legenda separada pelas cores dos contadores.
- Apresente um guia interativo com o visual do board e ensine a criar e aprovar o plano no harness antes de chamar a skill Prumo.
- Oriente a primeira abertura destacando o Guia e permita simular essa experiência por `?onboarding=first-run`, preservando os planos existentes.
- Alinhe as colunas de comandos sem divisória na primeira coluna de cada linha.
- Conte somente disparos de Planejamento, Execução e Revisão na coordenação manual e apresente os três em uma única linha; discussão, retentativas e comandos técnicos ficam fora da estimativa.
- Simplifique a parcela estimada com um tracejado horizontal e remova os selos de estado dos ganhos e de estimativa da coordenação manual.
- Mantenha os identificadores T* brancos no guia e no board e substitua as bolinhas pulsantes de atividade por spinners circulares sincronizados.
- Alinhe os marcadores ao centro dos títulos das fases e preserve a bolinha de tamanho constante com o spinner ao redor.
- Organize o guia em cinco frentes: motivo, entidades, dashboard, resultados e uso. Reutilize as interfaces reais com dados fictícios isolados, os quatro ícones dos ambientes e controles em minúsculas.

## 2.2.0 — 2026-09-30

- Aplique a paleta dos estados aos cards e filtros, selecione tarefas por clique e navegue até as fases diretamente.
- Simplifique os cards, alinhe os controles e apresente o guia em tela cheia com nomes consistentes dos agentes.
- Separe o ganho aferido por paralelismo da estimativa fixa de três minutos por comando registrado, incluindo consultas e falhas; históricos incompletos continuam identificados.
- Preserve os IDs iniciais e vincule correções sincronizadas por sufixos de letras, mantendo aliases e dependências históricas.
- Verifique atualizações a partir de todas as versões publicadas com um pacote candidato novo e ambientes isolados.
- Aguarde a saída completa do updater e encerre dashboards de teste por chave exclusiva do cenário, preservando processos alheios.

## 2.1.2 — 2026-09-28

### Corrigido — Histórico e verificação entre sistemas

- Reinicie a paginação do histórico quando o arquivo for substituído e o sistema de arquivos reutilizar seu identificador, mesmo com registros iniciais idênticos.
- Repita consultas temporariamente indisponíveis do dashboard por um prazo limitado antes de informar conflito de porta. Respostas de outro programa continuam recusadas e somente processos comprovadamente gerenciados podem ser encerrados.
- Amplie a tolerância de inicialização no Windows para aceitar lançadores lentos, mantendo um limite de consultas quando o serviço nunca inicia.
- Resolva o caminho real das pastas temporárias nos testes de instalação para respeitar aliases do macOS sem enfraquecer as proteções contra links.
- Cubra reutilização de identidade de arquivo, recuperação de consultas e limites de verificação com regressões determinísticas.

### Corrigido — Comandos, concorrência e recuperação

- Rejeite argumentos inválidos, repetidos e incompatíveis antes de alterar dados ou iniciar serviços.
- Recupere a liberação concorrente de bloqueios e mantenha execuções válidas visíveis quando outra execução tiver estado inválido.
- Valide contratos malformados e caminhos de atualização antes da execução.
- Preserve PID e idioma do dashboard quando uma troca de idioma, registro ou encerramento falhar, permitindo nova tentativa sem encerrar processos alheios.
- Mantenha os filtros do dashboard exclusivos e inclua as dependências necessárias ao motor e ao servidor instalados.

### Melhorado — Testes e integração contínua

- Amplie os testes de comandos, planejamento, validação, instalação, atualização e dashboard.
- Corrija o cancelamento de testes no Node.js 22 e a limpeza de pastas temporárias no Windows.
- Siga o planejamento e os critérios de revisão de cada versão histórica; registre novo aceite quando o contrato da tarefa mudar.
- Inclua o histórico de releases no CI, limite a concorrência e reserve prazo suficiente para as integrações ampliadas.

## 2.1.1 — 2026-09-28

### Fixed — Dashboard restart after update

- Restart the automatic dashboard after `prumo update` even when the recorded process id is missing or stale, so the served version always matches the installation.
- Prove dashboard ownership through a fast Windows process query, with PowerShell only as a fallback, and keep the recorded process until the old one is replaced.
- Never stop a program that is not the managed Prumo dashboard; explain how to free the port instead.
- Cover the restart in the upgrade matrix with the dashboard running before the update.

## 2.1.0 — 2026-09-28

Versions 1.3.17 and 2.0.0 were never published to npm. Installations on npm 1.3.16 update directly to 2.1.0, and `prumo update` shows the 1.3.17, 2.0.0 and 2.1.0 notes together.

### Changed — Results focused on the parallel gain

- Show the measured parallel-gain card and, below it, a manual-coordination estimate of a fixed 3 minutes per execution, review and retry command, labeled as an estimate and kept out of the measured savings.
- Remove the results timeline, reviewer gate, agent-time card and task detail blocks from the results view.

### Improved — Run selector progress

- Split the run selector into "in progress" and "in prumo" tabs with per-run task progress and activity; both filters can be active together.
- Count a run as in prumo once every task is done or skipped by the user's decision, with at least one done, consistently in the selector, `/api/runs` and the gain summary; name skipped tasks next to the count.
- Keep finished runs out of "in progress" when an older installed server omits completion data, and show "paused" only for runs with pending work and no activity.
- Drop the illustrative demo run from the selector.

### Improved — Dashboard interactions

- Keep the orchestrator and role cards pinned while the graph scrolls, with a compact strip on narrow screens.
- Open linked or available tasks directly, fill the selected task and highlight its card; "see detail" keeps a pinned popover open.
- Hide the collapsed sidebar completely, never scroll the page sideways, and name where the dashboard is served from: repository and commit, global package or installed copy.
- Describe freed dispatch slots in the event history.

### Added — Engine identity and planning metadata

- Identify the running engine in `prumo status`.
- Accept manual estimates as task metadata.
- Explain superseded discussion and planning rounds and summarize planned open questions.
- Mark an open planning round stale once `sync-plan` requires a contract confirmation, and report metadata-only `sync-plan` updates.
- Warn about unfinished steps when a blocked task resumes into review, and keep `start` working for runs without a recorded authorization scope.

### Fixed — Shell-aware commands and translations

- Print the progress line from `start` in POSIX syntax under Git Bash and other POSIX shells, and in PowerShell syntax otherwise.
- Prefer the most specific translation template, translate contract drift details and add Brazilian Portuguese text for phase discussion and planning messages.

### Fixed — Updating 1.2.x runs

- Let a 1.2 run with a started per-task planning attempt continue review, validation and completion after the update instead of being frozen by the migration gate.
- Name the phase workflow in `start` once a run adopts phase planning.
- Verify updates from tagged releases since 1.0.2 and confirm that the updated dashboard reads their runs.

### Changed — Skill organized by step

- Turn SKILL.md into a compact router that names the reference to read in each state.
- Move discussion, planning, dispatch, contract, review and recovery detail into step references, each with a complete Brazilian Portuguese pair, and add a contents index and command reference to the runtime reference.

## 2.0.0 — 2026-09-24

### Fixed — Content-addressed installations

- Identify same-version installations by the bytes in their distributed package and verify the full payload.
- Compare registered installations in the same language, including DeepSeek Harness.

### Fixed — Durable dashboard refresh

- Expose the served package identity through `/api/about` and the dashboard footer.
- Persist same-version CLI refreshes in the managed global package and verify the restarted server serves the expected identity.
- Identify port occupants without terminating another process or changing ports.

### Improved — Versioned package safety

- Require a SemVer bump when distributed package bytes differ from the last-release baseline.
- Validate local CLI archives in isolation and restore the previous global package if replacement verification fails.
- Report Codex skill activation as pending only when the Prumo skill entry itself is disabled.

### Added — Decisions and execution authorization

- Link open questions to a decision deadline, bring them back when their target is discussed or planned, and retain unresolved questions across plan synchronization.
- Record user-approved execution scope and automatic or manual dispatch, with fresh confirmation for each manual dispatch and renewed authorization after contract changes.
- Announce newly eligible phases without opening them, and preserve blocking questions, options and answers in task history.

### Fixed — Planning contracts and diagnostics

- Explain stale discussion and planning rounds, show unsynchronized plan changes, and require explicit acceptance of changed task contracts.
- Reject conflicting validation requirements, writes outside approved task paths and nonexistent path prefixes before execution.
- Persist short task and plan summaries, identify the plan followed by each attempt, and keep those fields outside the execution contract.

### Improved — Evidence and dashboard workflow

- Show validation output and individual checks, track reported executor and reviewer progress, and reject empty notes.
- Keep the dashboard's task selection, dependency context, fixed-scale scrolling, event labels, history and brand consistent across the graph and results.
- Exclude waiting and unmeasured planning envelopes from agent work time and the critical path; fold long idle gaps in the results timeline.

### Improved — Measured activity and parallel gain

- Load the complete event history for the selected run and keep the graph and results tied to that run during refreshes.
- Count activity between nearby recorded milestones; mark longer gaps and incomplete event history as unmeasured.
- Compare recorded work done one task at a time with overlapping work, and show manual dispatch, review and retry coordination as a separate editable estimate.

### Added — First-run dashboard guide

- Walk through Prumo roles, task flow and the live dashboard in six steps, with an explicitly illustrative example when no run is available.
- Explain measured gains only for a completed run with complete measurements; keep keyboard controls and a reopen action available.

## 1.3.17 — 2026-09-21

### Fixed — Safe plan synchronization

- Synchronize approved contracts for every nonterminal task while preserving lifecycle, attempts, evidence and terminal history.
- Recheck dependencies after synchronization, including legacy attempts, and prevent `--force` from bypassing unfinished prerequisites.
- Invalidate prior validation receipts when dependencies, phase, touched paths or other execution scope changes.

### Improved — Actionable graph diagnostics

- Show bounded field-level contract changes and exact dependency differences after `sync-plan`.
- Warn when a blocked task cites missing or reversed dependencies, and when a newly added task has no dependents.
- Recover stale pre-migration plan sources from central Prumo storage and record diagnostic-only synchronization events.

### Fixed — Partial run migration

- Adopt the current planning structure without interrupting active legacy attempts or holding unrelated new work.
- Apply discussion and planning gates to unstarted tasks and keep engine and dashboard state derivation aligned.
- Supersede stale discussion rounds after an approved plan changes so the complete current scope can be discussed again.

## 1.3.16 — 2026-09-18

### Improved — Complete installed guidance

- Document recoverable updates, safe run migration, transactional graph-foreman storage migration and dashboard restart ownership in English and Brazilian Portuguese.
- Explain the current PO First evidence, counterexample and prioritized-suggestion rules in both installation guides.
- Install and update both READMEs, the skill and runtime references consistently across Claude Code, Kiro and Codex.

### Fixed — Immutable skip decisions

- Require a nonempty reason when explicitly skipping work.
- Close an active delivery attempt as skipped without creating a validation receipt.
- Refuse to rewrite tasks that are already done or skipped.

## 1.3.15 — 2026-09-18

### Fixed — Recoverable updates

- Recover damaged installation markers only from registered installations and byte-verified Prumo backups.
- Reapply an update when managed files differ, an activation remains pending or the global CLI is absent.
- Refuse to replace a newer global CLI with an older npm `latest` release.

### Fixed — Transactional legacy migration

- Detect concurrent workspace changes before deleting generated legacy execution data.
- Restore a relocated workspace when a later installation step fails and preserve durable internal links across migration and restore.
- Refuse a migration before changing its source when a durable link targets an empty directory that cannot be recreated.

### Fixed — Dashboard restart ownership

- Wait for the previous Windows dashboard to release its port before starting its replacement.
- Avoid duplicate managed processes when the scheduled task is missing but the dashboard is already running.
- Persist a created Startup fallback before reporting a restart failure so a later disable removes it.

### Fixed — Task history consistency

- Close the active delivery attempt when a task is explicitly skipped without fabricating a validation receipt.
- Require `sync-plan` before retry when approved global plan decisions changed.

## 1.3.14 — 2026-09-18

### Fixed — Minimal legacy migration

- Move only graph state, saved graph backups and top-level plan or handoff files from a legacy graph-foreman workspace.
- Delete generated execution directories, dependency copies and build outputs after the required state is verified in Prumo storage.
- Complete the shared migration once instead of repeating a full workspace copy for Claude Code, Kiro and Codex.

### Improved — Fast first update

- Keep the recoverable state backup proportional to the plan data instead of the full execution workspace.
- Preserve conflicting graph copies and refuse migration rather than replacing current state.

## 1.3.13 — 2026-09-18

### Fixed — Bounded workspace updates

- Relocate a previously unmigrated central workspace without retaining its file payloads in the Node.js heap.
- Keep the original workspace inside the recoverable installation backup while copying and byte-verifying the destination.
- Detect concurrent workspace changes, preserve junction targets and report the migration instead of leaving the progress label on a harness update.

### Fixed — Current-version updates

- End `prumo update` before launching the isolated npm updater when the CLI and every managed Claude Code, Kiro and Codex installation already match npm `latest`.
- Continue the update when any one managed harness is stale or when an explicit language change was requested.

## 1.3.12 — 2026-09-17

### Improved — Evidence-focused PO First

- Preserve ordering, precedence, boundaries, invalid input and state transitions as explicit acceptance dimensions instead of collapsing them into a happy-path rule.
- Stop investigation once every material criterion and the highest-risk focused counterexample have current evidence, avoiding repeated sources and equivalent checks.
- Lead final reports with the observable result, followed by the relevant change, evidence and material limitation in language product stakeholders can use.

### Improved — Independent adversarial review

- Require the reviewer to derive one focused counterexample independently from the executor and implementation.
- Reject a plan defect when approved checks cannot establish a current criterion, even if unrelated tests pass.
- Keep reviews and suggestions proportional to concrete risks and useful next actions.

## 1.3.11 — 2026-09-17

### Fixed — Filtered graph context

- Keep every task and phase visible while dimming and disabling cards outside the selected filter.
- Preserve graph positions, zoom and canvas size when filters or dependency context change.
- Keep only matching tasks and their requested dependency context interactive.

### Fixed — Safe candidate updates

- Refuse to replace a locally installed newer candidate with an older npm `latest` release.
- Allow longer Windows cleanup retries after the isolated npm updater exits.

### Fixed — macOS path aliases

- Canonicalize the user home before checking linked installation paths, accepting macOS `/var` to `/private/var` aliases without weakening protection for linked skill directories.

## 1.3.10 — 2026-09-16

### Improved — Assertive next steps

- Give one to three concrete, prioritized suggestions when a substantive response warrants a next action.
- Add a fourth suggestion only when critical to prevent material failure, loss or blockage.
- Omit suggestions from trivial confirmations and completed work with no useful next action.

## 1.3.9 — 2026-09-16

### Fixed — Persistent Windows dashboard

- Launch the Windows Startup fallback with the configured environment and a stable working directory.
- Resolve and persist the actual server PID across activation, login and restart, accepting equivalent Windows path spelling while verifying process ownership.
- Bound process discovery and include the actual startup or restart error in CLI failures.

### Fixed — Dashboard failure recovery

- Keep healthy runs accessible when another graph directory is damaged or an update temporarily removes the dashboard page.
- Keep workspace auto-sync alive across incomplete state writes and retry synchronization failures.
- Report the version loaded at process startup instead of reading a newer package version into an older running process.

### Fixed — Complete harness updates

- Report invalid installation markers, continue updating independent harnesses and refuse to report overall success after a partial failure.
- Treat empty configuration and storage variables as unset, avoiding a false migration conflict with the current directory.

### Fixed — Dashboard filters and zoom

- Show matching tasks across all phases, compact empty lanes and include direct dependencies only when requested.
- Reveal a filtered-out task when opening its details from another panel.
- Preserve zoom and pan when opening or closing the legend.

### Fixed — Legacy workspace migration

- Preserve dependency links and Windows junctions, rebase internal targets and leave external targets untouched, with verified backup and rollback.
- Keep active legacy attempts resumable through independent review while structural migration is deferred; block new work until migration is safe.
- Exercise every version published on npm through its real updater, including merged history and in-flight work.

### Fixed — Interrupted update history

- Show release notes and the installed CLI version even when migration or activation remains incomplete.
- Retain the original update version until every installation succeeds, so retrying cannot lose missed release notes.
- Include the original npm releases in the update catalog, covering upgrades from 1.0.2 onward.
- Report each shared migration failure once across installed harnesses.

## 1.3.8 — 2026-09-15

- Allow user-selected independent phases to enter discussion and planning concurrently, regardless of phase numbering.
- Block an entire phase while any unfinished member has an unfinished external dependency, and show the blocking phase in the CLI and dashboard.
- Tell agents to preserve approved phase assignments and dependencies instead of rewriting the graph to bypass planning blockers.
- Keep new central runs in `~/.local/share/prumo` and follow stale central root references after verified graph-foreman migration.

## 1.3.7 — 2026-09-14

- Toggle the dashboard fit button between fitting the complete graph and a centered 100% view.
- Recover Windows dashboard restart when its saved process identity is stale or process discovery trails dashboard readiness.
- Wait for the previous dashboard to release its port and allow up to five seconds for startup before reporting failure.

## 1.3.6 — 2026-09-14

- Preserve the configured isolated environment when starting the dashboard in the background.
- Recognize Windows Startup dashboard processes despite harmless command-line spacing and filter candidates before exact ownership checks.
- Bound Windows process queries and refuse to downgrade runs written by a newer state schema.
- Verify clean npm/Bun installation, published 1.0.8 upgrade, legacy workspace migration, merged-task preservation and real Windows Startup restart end to end.

## 1.3.5 — 2026-09-14

- Move central graph-foreman workspaces to `~/.local/share/prumo` only after copying and byte-checking every file; preserve project-local runs and roll back conflicts.
- Treat a Windows-locked but empty legacy directory as completed data migration, while refusing cleanup if any file remains.
- Adopt a running legacy dashboard without a saved preference during update and preserve explicit opt-out.
- Choose phase columns from the available canvas, but grow each phase lane only as far as its task cards require.
- Expose `prumo migrate [--check] [--run <name>]` through the main CLI.

## 1.3.4 — 2026-09-14

- Show every missed release note when `prumo update` crosses multiple versions.
- Use the oldest installed CLI or harness version as the starting point so every updated environment receives its full change history.
- Add a versioned, idempotent state migration that runs before engine commands, backs up legacy state and enables discussion and planning gates without opening a round.
- Preserve `done` and `skipped` tasks byte-for-byte and refuse migration when active work or attempts make structural conversion unsafe.
- Add `migrate --check` for a read-only compatibility check and mark affected runs in `runs` output.

## 1.3.3 — 2026-09-14

- Resume corrective review at the first invalid validation step instead of repeating every earlier deterministic check.
- Add opt-in `cachePaths` to `cacheable` static steps, allowing a later reviewer to reuse prior passing receipts only when those declared files are unchanged.
- Keep functional checks and any static check without a safe path scope non-reusable across attempts.

## 1.3.2 — 2026-09-13

- Treat an explicitly named task as a hard planning boundary: use one discussion and one planner, and keep its prerequisites, evidence gaps and internal deliverables inside that task plan.
- Require explicit user approval before adding helper tasks, planning sibling tasks or dispatching extra planners.
- Keep graph-wide legacy contract normalization separate from planning scope, so migration does not silently expand the requested work.

## 1.3.1 — 2026-09-13

- Enforce declared phase order for discussion and planning: a later phase opens only after earlier phases are terminal, except when it provides a direct or transitive dependency required by nonterminal earlier work.
- Keep task dependencies from hiding the discussion and planning readiness of an eligible phase; they continue to gate executor dispatch after task plans exist.
- Require the Prumo skill to normalize every nonterminal legacy contract in the approved source, synchronize the original run and adopt eligible phases in order instead of creating an auxiliary run or migrating only the blocked task.

## 1.3.0 — 2026-09-13

- Start the read-only dashboard automatically after a global npm installation, with managed per-user startup on Windows, macOS and Linux and explicit `dashboard enable`, `disable` and `status` commands. Windows tries Task Scheduler first and falls back to one hidden current-user Startup entry when task creation is unavailable, without requiring administrator access.
- Discover registered Prumo workspaces without scanning the disk, expose `/api/health`, and preserve the dashboard as an observer that never synchronizes plans in global mode.
- Make large graphs responsive with lifecycle filters, optional direct dependency context, adaptive density, fixed-size arrowheads and a collapsible details panel.
- Discuss and plan once per phase. A read-only planner emits one immutable plan per task, records later-phase inputs and invalidates only plans affected by a material contract change.
- Reuse an approved task plan for ordinary executor retries; require a new revision only for a confirmed plan defect or changed contract.

## 1.2.2 — 2026-09-12

- Select discovery questions from the principal harness session's permitted native tools, including Codex asynchronous input and Claude Code AskUserQuestion, with structured conversational fallback for Kiro or other sessions without one. Require real answers before planning.
- Order the dashboard legend by lifecycle and color planning, execution and review counters consistently.
- Show executor step and validation-check fractions in event history, with attempt resets and explicit reused checks.

## 1.2.1 — 2026-09-12

### Added — Discuss before planning

- Run an agnostic discovery protocol in the principal Codex, Claude Code or Kiro conversation before dispatching the per-task planner. Every new task asks at least one contextual question, closes consequential PO First gray areas and records the answers for downstream work.
- Keep two planning levels explicit: global Plan/Spec mode defines the approved graph; each task then follows **discuss → plan → executor → reviewer** without requiring the whole execution to remain in Plan mode.
- Require `plan-task --context <discovery.json>` for new 1.2.1 tasks. The engine validates and atomically persists current discovery before changing the task to planning; the planner consumes it instead of asking again.
- Bind a canonical discovery digest to each planning round and taskPlan. Identical resubmission is a no-op; changed discovery supersedes the open round, and stale discovery cannot finish planning.

### Preserved — Compatibility and honest evidence

- Preserve 1.2.0 tasks and runs without retroactive discovery requirements. Tasks newly created by `init` or `sync-plan` receive `discoveryRequired: true`.
- Show escaped discovery research, questions, channels, coverage, decisions, deferred ideas and closure in the dashboard. The engine verifies structure and order, not the semantic quality of the conversation or the host UI used.

## 1.2.0 — 2026-09-12

### Added — Per-task research and planning

- Require a dedicated native planner for every new task after dependencies deliver and before execution. Apply PO First to current research, consequential questions, recorded decisions and task-specific execution plans without repeating global approval for ordinary refinement.
- Add `plan-task` and `finish-planning`, with structured sources/findings, decisions, steps, verification mappings and resolved blocking questions. Planning shares total agent capacity and does not consume an execution attempt.

### Added — Planning visibility

- Distinguish blue **ready to plan**, pink **in planning** and teal **ready to execute** in English and Brazilian Portuguese.
- Show a planner hub, role connections, task-plan details and planning time excluding pauses; retain all existing task states.
- Give the native run selector and its options explicit dark-theme colors to keep their text readable.

### Preserved — Existing work and independent review

- Preserve legacy tasks and history; tasks added to old runs require planning. Retry needs current research while retaining previous plans and receipts.
- Replan approved scope changes on paused active work, return it to blocked and explicitly resume the same attempt. Validation-only refresh still preserves execution.
- Keep independent review and behavioral gates. The engine checks structural evidence and context freshness; it does not certify research quality or real model dispatch.

## 1.1.2

### Fixed — Legacy run recovery

- Preserve completed and skipped legacy contracts during synchronization and retry; keep current contract and graph validation mandatory.
- Diagnose shell-consumed Windows paths before recording a validation attempt.

### Fixed — Windows state persistence

- Retry transient atomic rename failures with bounded backoff, preserve the previous state on failure and clean up owned temporary files when possible.

### Added — Executor alias and review guidance

- Accept `start --executor` as an alias for `--agent`, rejecting conflicting names.
- Explain that `validate --ok` executes real checks, environment failures require revalidation, and only an actual independent reviewer may approve work.

## 1.1.1

### English

#### Fixed

- Normal installation now uses the same compact progress display as updates; detailed file, backup and conflict output remains available with `--dry-run`.
- Harness detection now requires an executable, real configuration or managed installation marker; empty `~/.claude`, `~/.kiro` and `~/.codex` directories no longer select an environment.
- `retry` now refuses a failed task when its recorded contract differs from the approved plan and directs the agent to synchronize and inspect it first.
- New plans reject malformed functional validation during `init`; legacy pending tasks refuse dispatch until `sync-plan`, while active work can use `refresh-contract` without losing its attempt.
- Deterministic `static` steps marked `cacheable: true` can resume within the same attempt when the task, contract and Git workspace are unchanged; functional steps always run, and failures identify the exact step.

#### Added

- Successful updates now show English `Fixed` and `Added` highlights with descriptive subtitles for the installed version.
- The README now includes direct commands for automatic selection and each supported harness.

### Português (Brasil)

#### Corrigido

- A instalação normal agora usa o mesmo progresso enxuto das atualizações; arquivos, backups e conflitos continuam disponíveis com `--dry-run`.
- A detecção dos ambientes agora exige executável, configuração real ou marcador de instalação gerenciado; pastas vazias `~/.claude`, `~/.kiro` e `~/.codex` não selecionam mais um ambiente.
- `retry` agora recusa uma tarefa reprovada quando o contrato registrado difere do plano aprovado e orienta sincronizar e conferir primeiro.
- Planos novos recusam validação funcional malformada no `init`; tarefas legadas pendentes não são disparadas até `sync-plan`, enquanto trabalho ativo pode usar `refresh-contract` sem perder a tentativa.
- Passos `static` determinísticos marcados com `cacheable: true` podem ser retomados na mesma tentativa quando tarefa, contrato e árvore Git continuam iguais; passos funcionais sempre executam, e falhas identificam o passo exato.

#### Adicionado

- Atualizações concluídas agora mostram destaques em inglês com subtítulos descritivos de `Fixed` e `Added` para a versão instalada.
- O README agora inclui comandos diretos para seleção automática e cada ambiente compatível.

## 1.1.0

- Improve installation progress and harness detection, contract preflight, safe retry and resumable deterministic validation.
- Add English update highlights and direct installation commands. The original 1.1.0 snapshot is preserved by its recovered tag; 1.1.1 carries the subsequent release adjustments.

## 1.0.10

### English

- Migrate an existing graph-foreman skill into Prumo during installation: preserve non-product files, verify every written byte, then remove the legacy skill directory.
- Block conflicting custom files and roll back the affected installation group; existing run data stays at its original path.

### Português (Brasil)

- Migra uma skill graph-foreman existente para Prumo durante a instalação: preserva arquivos adicionais, confere cada byte gravado e depois remove a pasta legada da skill.
- Bloqueia conflitos entre arquivos personalizados e reverte o conjunto afetado; os dados das runs permanecem no caminho original.

## 1.0.9

### English

- Make `npx`/`bunx prumo update` install or update the global CLI, closing the upgrade gap for installations created by 1.0.5 or earlier; dry runs remain non-mutating.
- Keep one personal Prumo skill in Codex: prefer the shared `.agents/skills` root, while preserving `.codex/skills` when it is the only legacy installation.

### Português (Brasil)

- Faz `prumo update` via `npx`/`bunx` instalar ou atualizar a CLI global, fechando a lacuna de atualização para instalações criadas pela 1.0.5 ou anterior; a prévia continua sem alterações.
- Mantém uma única skill pessoal do Prumo no Codex: prioriza a raiz compartilhada `.agents/skills`, preservando `.codex/skills` quando ela for a única instalação legada.

## 1.0.8

### English

- Repaint the update progress line before every phase and use ASCII segments, preventing stale labels and broken bar glyphs in Windows terminals.
- Print the installed version below the success result and suppress successful npm runner notices while preserving actionable failure output.
- Move GitHub Actions from Node.js 20 runtimes to Node.js 24 and silence the optional empty-artifact warning.

### Português (Brasil)

- Limpa a linha de progresso antes de cada etapa e usa segmentos ASCII, evitando texto antigo e caracteres quebrados da barra em terminais Windows.
- Exibe a versão instalada abaixo do resultado de sucesso e oculta avisos do executor npm quando a atualização funciona, preservando erros úteis em falhas.
- Migra as GitHub Actions do runtime Node.js 20 para Node.js 24 e silencia o aviso de artefato opcional vazio.

## 1.0.7

### English

- Replace Windows `shell: true` npm launches with an explicit `cmd.exe` invocation, removing Node's `DEP0190` warning from `prumo -v`, installation and future updates.
- Make normal updates concise: hide npm chatter, show a colored phase progress bar in interactive terminals and finish with a single `Prumo updated successfully` result. `--dry-run` retains the detailed file and conflict preview; failures retain actionable errors.
- Detect complete same-version harness installations and report them without rewriting files or creating backups. The installer also skips reinstalling an already-current global CLI.

### Português (Brasil)

- Substitui chamadas npm com `shell: true` no Windows por invocação explícita do `cmd.exe`, removendo o aviso `DEP0190` de `prumo -v`, instalações e atualizações futuras.
- Torna a atualização normal enxuta: oculta o ruído do npm, exibe uma barra colorida de progresso por etapas em terminais interativos e termina com `Prumo atualizado com sucesso`. `--dry-run` preserva a prévia detalhada de arquivos e conflitos; falhas preservam erros úteis.
- Detecta instalações completas da mesma versão e informa o estado sem regravar arquivos nem criar backups. O instalador também evita reinstalar uma CLI global já atualizada.

## 1.0.6

### English

- Make a real installation persist the global `prumo` command. `prumo update` now updates that CLI and installed harness adapters together, so `prumo -v` reports the new version. Runner-based `npx`/`bunx update` remains non-global.
- Verify install, dry-run, self-update and `prumo -v` against an isolated npm prefix and registry; no test writes to the user's global installation.
- Remove nested borders from the dashboard's empty parallel-work state and ignore stale requests when switching runs, preventing old data from briefly repainting the selected plan.

### Português (Brasil)

- Faz a instalação real persistir o comando global `prumo`. `prumo update` passa a atualizar a CLI e os adaptadores instalados juntos; `prumo -v` mostra a nova versão. `npx`/`bunx update` continuam sem criar instalação global.
- Verifica instalação, prévia, autoatualização e `prumo -v` com prefixo e registro npm isolados; nenhum teste grava na instalação global do usuário.
- Remove bordas duplicadas do estado vazio no dashboard e ignora respostas antigas ao trocar de run, evitando que dados do plano anterior reapareçam brevemente.

## 1.0.5

### English

- Clarify domain-neutral contracts: separate approved context, current acceptance criteria and executable proof using existing fields. Replace superseded criteria instead of keeping contradictory historical requirements active.
- Document real rejection combined with an approved contract change: preserve the failure, synchronize the plan before retry, verify persisted criteria and dispatch the actual agent. Recover interrupted dispatch in the same attempt without inventing an implementation failure.
- Require relevant evidence for every functional criterion; clarify prerequisites, current test execution, artifact preservation and legitimate prose inspection without placeholder commands.
- Add an executable regression covering the combined rejection/change/retry lifecycle, including rejection of the old behavior and preservation of earlier evidence and unrelated active work. Keep engine commands, run formats and installer behavior unchanged.

### Português (Brasil)

- Esclarece contratos agnósticos: separa contexto aprovado, critérios vigentes e provas executáveis usando os campos existentes. Substitui critérios obsoletos sem manter requisitos históricos contraditórios ativos.
- Documenta reprovação real com mudança aprovada do contrato: preserva a falha, sincroniza o plano antes do retry, confere critérios persistidos e dispara o agente real. Recupera disparos interrompidos na mesma tentativa sem inventar falha da implementação.
- Exige evidência relevante para cada critério funcional; esclarece pré-requisitos, execução de testes atuais, preservação de artefatos e inspeção legítima em texto sem comandos de fachada.
- Adiciona regressão executável do ciclo de reprovação/alteração/retry, incluindo recusa do comportamento antigo e preservação das evidências anteriores e de trabalho ativo independente. Preserva comandos do motor, formatos das runs e comportamento do instalador.

## 1.0.4

### English

- Detect available Claude Code, Kiro and Codex environments and let users select one, several or all with terminal checkboxes. Add `install --all` for unattended installation; keep explicit harness flags and preview support.
- Use the operating system's configured country/region for the initial language: Brazil selects PT-BR; other regions or unavailable settings select English. Preserve installed preferences and explicit `--lang` overrides.
- Remove the dashboard language selector. The dashboard follows the installation, including when served by an already-running legacy server; browser language and old browser preferences no longer override it.
- Preserve existing graph-foreman runs, backups, compatibility entrypoints and automatic updates.

### Português (Brasil)

- Detecta Claude Code, Kiro e Codex disponíveis e permite selecionar um, vários ou todos com caixas de seleção no terminal. Adiciona `install --all` para instalação sem interação; preserva opções explícitas de ambiente e prévia.
- Usa o país/região configurado no sistema para o idioma inicial: Brasil seleciona PT-BR; demais regiões ou configuração indisponível selecionam inglês. Preserva preferências instaladas e escolhas explícitas com `--lang`.
- Remove o seletor de idioma do dashboard. O dashboard segue a instalação, inclusive em servidores legados já abertos; o idioma e as preferências antigas do navegador não o sobrescrevem.
- Preserva runs do graph-foreman, backups, caminhos de compatibilidade e atualização automática.

## 1.0.3

### English

- Standardize the displayed product name as Prumo across documentation, the installer, messages, skill instructions and dashboard. Keep commands, environment variables, storage keys and data formats compatible.
- Use version-only GitHub release titles. Register 1.0.1 retrospectively from the npm-scope change preceding 1.0.2; it was not previously published on npm.
- Align workspace setup examples with the engine: preserve explicit paths and reuse an existing central graph-foreman store across local harnesses; create the central directories when absent.
- Preserve the immutable npm 1.0.2 package; the branding adjustment ships as 1.0.3.

### Português (Brasil)

- Padroniza o nome visível como Prumo na documentação, instalador, mensagens, instruções da skill e dashboard. Preserva comandos, variáveis de ambiente, identificadores de armazenamento e formatos de dados.
- Usa somente a versão nos títulos das releases do GitHub. Registra a 1.0.1 retrospectivamente a partir da alteração do escopo npm anterior à 1.0.2; ela não havia sido publicada no npm.
- Alinha os exemplos de preparação ao motor: preserva caminhos explícitos e reutiliza o armazenamento central existente do graph-foreman entre ambientes locais; cria as pastas centrais quando ausentes.
- Preserva o pacote npm 1.0.2, que é imutável; o ajuste de marca sai na 1.0.3.

## 1.0.2

### English

- Use the npm package name `@henri-ralmeida/prumo`; keep the product, executable and skill named Prumo / `prumo`.
- Add `prumo update`: fetch the latest published installer, detect previously installed environments and registered custom paths, and preserve each installation's language. Preview, backups, independent conflicts and rollback reuse the installation workflow. Environments containing only graph-foreman remain untouched.
- Verify the public update command against a temporary npm registry, including old installations, preview and download failure.
- This is the first npm publication. GitHub's initial 1.0.0 release remains in history; no 1.0.1 npm package was published.

### Português (Brasil)

- Usa o nome npm `@henri-ralmeida/prumo`; mantém produto, executável e skill como Prumo / `prumo`.
- Adiciona `prumo update`: busca o instalador publicado mais recente, detecta ambientes já instalados e caminhos personalizados registrados, preservando o idioma de cada instalação. Prévia, backups, conflitos independentes e reversão reutilizam a instalação. Ambientes que contêm somente graph-foreman permanecem intactos.
- Verifica o comando público de atualização com registro npm temporário, instalações antigas, prévia e falha no download.
- Esta é a primeira publicação no npm. A release inicial 1.0.0 do GitHub permanece no histórico; não houve pacote 1.0.1 publicado no npm.

## 1.0.1

- Correct the npm scope to `@henri-ralmeida/prumo` and align package metadata with the retrospective 1.0.1 release.
- Recover the existing release commit so the tag and package version agree. This version was not previously published on npm.

## 1.0.0

### English

- Introduce Prumo: graph-foreman plus PO First, with one shared engine for Claude Code, Kiro and Codex.
- Add a persistent, dependency-free installer with preview, complete installation/configuration backups, independent conflict handling and restore.
- Preserve existing run locations, schemas and old entrypoints; installing never resumes tasks or manufactures attempts.
- Require executable behavioral evidence for functional approval while preserving justified inspection for documentation and other non-runtime work.
- Preserve attempts and paused state during contract refresh and direct review handoff; discard obsolete validation receipts.
- Add English/Brazilian Portuguese interface, messages, dashboard and documentation. Keep agent instructions in English and user data unchanged.
- Describe dashboard timings as observations; duration alone does not prove coverage, defects or a reason to disable review.
- Add Windows/macOS/Linux CI for Node.js 22 and 24, plus package-runner smoke checks.

### Português (Brasil)

- Apresenta Prumo: graph-foreman com PO First e motor comum para Claude Code, Kiro e Codex.
- Adiciona instalador persistente, sem dependências, com prévia, backup completo das instalações/configurações, conflitos isolados e reversão.
- Preserva locais dos planos, formatos e caminhos antigos; instalar não retoma tarefas nem cria tentativas.
- Exige evidência comportamental executável para mudanças funcionais, preservando inspeções justificadas de documentação e outros trabalhos sem efeito de execução.
- Preserva tentativas e pausas ao atualizar contratos e encaminhar revisões; descarta recibos desatualizados.
- Adiciona interface, mensagens, dashboard e documentação em inglês/PT-BR. Mantém instruções internas em inglês e dados intactos.
- Apresenta tempos como observações; duração isolada não comprova cobertura, defeitos ou motivo para dispensar revisão.
- Adiciona CI Windows/macOS/Linux com Node.js 22 e 24 e conferência da execução do pacote pelos gerenciadores.

## Upstream

Forked from [JrSantiaggo/graph-foreman](https://github.com/JrSantiaggo/graph-foreman) under its MIT license. Prumo's first public release is 1.0.0; earlier local corrections were not published Prumo releases.

Baseado em graph-foreman, preservando a licença MIT e o histórico Git. A primeira release pública do Prumo é 1.0.0; as correções locais anteriores não foram releases publicadas do Prumo.

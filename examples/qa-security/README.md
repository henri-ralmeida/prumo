# Demonstração de QA e segurança

A demanda fictícia organiza a reserva de salas por horário. Uma equipe pode reservar, receber uma confirmação e cancelar. A disponibilidade e o resumo ajudam a decidir se outra equipe pode ocupar a sala.

Na raiz do Prumo, execute `node examples/qa-security/seed.mjs` para criar um espaço de teste isolado. Acrescente `--dashboard` para registrar uma nova cópia no dashboard local. Selecione **Demonstração · Reserva de salas** no seletor de plano.

- Abra **Spec QA**. O relatório mostra a proteção contra sobreposição, duas divergências observadas e a limitação de um provedor de avisos simulado. Selecione um achado e copie o prompt para o chat principal. O Orquestrador apresenta o plano antes de criar as correções selecionadas no mesmo grafo.
- Abra **Spec Segurança** e consulte o relatório. A demonstração verifica se o registro operacional exclui o contato usado na solicitação. O app local é um módulo em memória e o relatório registra o limite dessa verificação.

O comando copia o aplicativo para o espaço fictício, onde você pode testar as correções. Os testes básicos estão em `checks.test.mjs`. O aplicativo contém dois defeitos funcionais intencionais para praticar o fluxo de correção. As revisões gravadas pertencem à demonstração e usam dados sintéticos.

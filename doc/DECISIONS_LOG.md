# Decisions Log — Flux

ADRs curtos das escolhas que **não são óbvias** e que, se desfeitas por alguém
"otimizando", reintroduzem um bug já pago. Formato: contexto → opções → decisão →
guard de regressão.

Não é diário de bordo: aqui não há logs de terminal, tentativas numeradas nem
dados reais de incidente. Autópsia com identificadores vive em `doc/private/`.

| ADR | Tema |
| :-- | :-- |
| 001 | Atomicidade do ingest |
| 002 | Dedupe de billing por notification id |
| 003 | Manifest HMAC do gateway |
| 004 | `await` no processamento inline |
| 005 | Resolução de org existing-first |
| 006 | Troca de tier via checkout |
| 007 | Cota: pausa total do recebimento |
| 008 | Teto de mensagens lido do banco |
| 009 | View de acesso como matriz única |
| 010 | 1 org = 1 instância = 1 token |
| 011 | Recursos firehose são opt-in |
| 012 | Marca histórica de primeira ativação |
| 013 | Flag nasce junto com o gate |
| 014 | Hierarquia de superfícies |
| 015 | Banco é espelho da conexão |
| 016 | Documentação em duas camadas |

---

## ADR-001 — Get-or-create de demanda é atômico no banco

**Contexto.** Rajada de webhooks do mesmo contato (imagem + texto com poucos ms de
diferença) criou duas demandas: havia janela entre o SELECT "procura aberta" e o
INSERT "cria".

**Opções.** Trava na aplicação; dedup só por id de mensagem; RPC com advisory lock.

**Decisão.** RPC de upsert com **advisory lock transacional por (org + contato)**.
O segundo webhook espera o lock e cai no ramo de reuso (`created=false`). Contatos
e orgs diferentes seguem paralelos. Dedup por id de mensagem permanece como
segundo guard independente. Assignment automático roda **só** no ramo de criação.

**Guard.** Não remover o lock alegando que o dedup de mensagem já cobre — são
camadas diferentes. Smoke de RPC com ramos precisa exercitar **todos** os ramos:
o primeiro teste cobriu só o reuso e o bug apareceu em produção. Em funções
`RETURNS TABLE`, qualificar o `RETURNING` (nomes de saída viram variáveis e geram
ambiguidade).

---

## ADR-002 — Dedupe de billing pelo id da notificação

**Contexto.** O mesmo preapproval gera notificações distintas ao longo do ciclo
(autorizado, pausado, cancelado). Retry do gateway reenvia a **mesma** notificação.

**Opções.** Deduplicar pelo id do recurso; deduplicar por tupla topic+recurso+ação;
deduplicar pelo id da notificação.

**Decisão.** Coluna de evento externo = **id da notificação**, com unique e insert
idempotente. Usar o id do recurso perderia transições legítimas do ciclo.

**Guard.** Se alguém trocar a âncora para o id do recurso, cancelamento/pausa
deixam de ser processados após a criação. Sintoma: eventos "duplicados" que na
verdade eram transições novas.

---

## ADR-003 — Manifest HMAC do gateway de pagamento

**Contexto.** Assinatura inválida em todos os eventos. A documentação oficial e as
notas internas antigas descreviam um manifest com **espaços** e o id vindo do body.

**Opções.** Quatro variações de manifest × duas interpretações da chave (hex vs
UTF-8), testadas contra um evento real com o secret correto.

**Decisão.** A única combinação que valida:

```
id:{data.id};request-id:{x-request-id};ts:{ts};
```

ponto-e-vírgula **com trailing**, `data.id` em **lowercase**, chave como **UTF-8**
(não hex-decodificada), `data.id` extraído da **query** (com fallback). Corpo lido
**cru** antes do parse. Comparação timing-safe.

**Guard.** As notas antigas ("espaços", "id do body") estão **superadas**. Não
"consertar" de volta para elas. Ausência de `x-request-id` não é mais tolerada.

---

## ADR-004 — O receiver aguarda o processor

**Contexto.** Eventos ficavam presos em `received` sem processamento: o disparo
fire-and-forget congelava a promise quando a função serverless encerrava.

**Opções.** Fila externa; cron como caminho principal; `await` inline.

**Decisão.** `await` no processamento inline é **contrato**. O cron é rede de
segurança, não o caminho feliz.

**Guard.** Qualquer `void processX()` no receiver reintroduz o congelamento. Prova
de saúde: log de conclusão do processor com outcome/duração por evento.

---

## ADR-005 — Resolução de org: subscription existente primeiro

**Contexto.** Eventos de ciclo de vida morriam em "org não resolvida": o intent de
checkout já tinha sido consumido na criação, e a resolução dependia dele.

**Opções.** Intent como fonte permanente; referência externa como única fonte;
existing-first com intent só na criação.

**Decisão.** Para eventos de ciclo de vida, a **subscription existente** é a fonte
da org. Referência externa/intent entram apenas quando **não existe** subscription
(caminho de criação), com janela de 24h.

**Guard.** Não inverter a ordem. O fluxo de checkout hospedado não carrega
referência externa de forma confiável — depender dela quebra a criação.

---

## ADR-006 — Troca de plano usa o mesmo checkout da primeira compra

**Contexto.** Não há endpoint nativo de troca. Criar o novo preapproval via API
encadeou erros: exigia cartão server-side, depois e-mail do pagador, e por fim
rejeitou mistura de identidade real × teste.

**Opções.** API de criação com referência externa determinística (abandonada);
URL do plano + intent marcado com a transição (adotada).

**Decisão.** Troca = **URL do plano** (mesmo checkout, mesmo pagador logado) +
intent com `transition_id`. Quem fica `pending` é a **transição**, nunca a
subscription — a antiga segue ativa até a aprovação, preservando acesso. A conclusão
é uma RPC atômica com advisory lock por org; o cancelamento do preapproval legado é
feito pelo cron, com retry/backoff. SQL nunca chama a API do gateway.

**Guard.** Não marcar a subscription como "pending_switch" (cria estado ambíguo e
buraco de acesso). Não reativar subscription histórica de troca, mesmo que o
preapproval antigo ainda apareça autorizado no gateway. Prorrateio não existe:
troca abre ciclo cheio.

---

## ADR-007 — Estouro de cota pausa TODO o recebimento

**Contexto.** A primeira implementação abria exceção: demanda já aberta do contato
continuava recebendo. Bastava uma demanda antiga aberta para a cota deixar de
defender receita — várias mensagens atravessaram com a cota estourada.

**Opções.** Exceção de continuação (A); pausa total do recebimento (B).

**Decisão.** **B.** No estouro, todo `message_in` pausa até o próximo ciclo. Envio,
histórico e criação manual permanecem liberados. Estouro de cota **não suspende** a
conta — suspensão é gatilho de inadimplência.

**Guard.** Não reintroduzir exceção por demanda aberta, por "melhorar UX". O texto
da política de cobrança e o código precisam dizer a mesma coisa.

---

## ADR-008 — Teto de mensagens vem do banco em runtime

**Contexto.** O portal edita os limites do tier. Uma constante em TypeScript
driftaria silenciosamente do valor real cobrado.

**Opções.** Constante TS como autoridade; banco como autoridade com contrato TS de
apoio.

**Decisão.** Enforcement de mensagens lê `tiers.limits` **em runtime**. O contrato
TS é snapshot para UI/marketing e gate de operadores. Janela da cota = período de
cobrança; sem âncora temporal resolvível, *fail-open* (não enforce e loga).

**Guard.** Prova empírica: baixar o teto pelo portal barra o recebimento seguinte
**sem deploy**. Se isso parar de acontecer, alguém religou o enforcement à
constante.

---

## ADR-009 — Uma view é a matriz de acesso

**Contexto.** Derivação de acesso duplicada em TypeScript divergia entre ingest,
envio, criação, banner e portal.

**Opções.** Helper TS por consumidor; view SQL única consumida por um helper.

**Decisão.** View no banco com a matriz completa (incluindo estados históricos de
troca e cancelamento dentro do período pago). Um helper com memo de 60s/org
alimenta todos os consumidores.

**Guard.** Não recomputar acesso em TS "só nesse caso". Estados novos entram na
view **e** no enum juntos; capacidade no schema sem handler que escreve o estado
não é funcionalidade entregue.

---

## ADR-010 — 1 organização = 1 instância = 1 token

**Contexto.** Durante uma migração de domínio, a instância de uma org foi apontada
para o token de outra: mensagens de clientes de A caíram na fila de B.

**Opções.** Múltiplas instâncias por org; uma instância por org com nome
determinístico e token próprio.

**Decisão.** `instance_name = org_<orgId>`, um token por org, sempre. Canais futuros
são tipos distintos, nunca instâncias extras de WhatsApp. Validação de webhook
compara **domínio e dono do token** — URL idêntica em duas instâncias é incidentes
esperado.

**Guard.** Ao reapontar webhook, conferir por instância (não em lote). Dívida
registrada: guard **no destino** rejeitando payload cuja instância não pertence à
org dona do token. Enquanto ele não existir, a configuração na origem é a única
defesa. Autópsia com identificadores: `doc/private/INCIDENTS.md`.

---

## ADR-011 — Recursos "firehose" são opt-in com reconhecimento

**Contexto.** Grupos multiplicam volume de mensagens/mídia e trazem dado de
terceiros que não é cliente da org.

**Opções.** Ligado por default; desligado por default com toggle simples; desligado
com reconhecimento explícito.

**Decisão.** Default **OFF** no banco + `acknowledged: true` validado no
**servidor** + modal de aviso no front. Desativação imediata, sem cerimônia.

**Guard.** Fallback de leitura deve ser `?? false`. O mesmo padrão se aplica a
notificações proativas (opt-in por canal) e IA (opt-in com aviso de custo). Não
ligar firehose por default para "aumentar engajamento".

---

## ADR-012 — Marca histórica de primeira ativação nunca é zerada

**Contexto.** Depois de conectar e desconectar, o usuário era arrancado de volta
ao wizard — o gatilho olhava só o status atual.

**Opções.** Status atual como gatilho; timestamp histórico de primeira conexão.

**Decisão.** O timestamp de conexão é gravado ao conectar e **nunca** zerado no
disconnect. O gatilho do wizard exige "nunca conectou". Depois da primeira
ativação, reconectar é ato de gestão nas configurações.

**Guard.** Não zerar em ação reversível. O padrão se repete para outras primeiras
ativações (primeira notificação, primeiro uso de IA).

---

## ADR-013 — Flag nasce junto com o gate

**Contexto.** Entregar só a capacidade de flags cria feature morta: ninguém sabe
quais features são controladas nem onde está o gate.

**Opções.** Motor de flags agora, adoção depois; cada fase dona registra e wireia.

**Decisão.** Cada fase, ao fechar, (1) registra a flag com `default_state` igual à
realidade atual (zero mudança de comportamento) e (2) wireia o gate — assert no
servidor **e** gate no cliente — no mesmo PR. Precedência do motor não muda.

**Guard.** Assert server-side sem gate client é superfície invisível; gate client
sem assert é segurança de fachada. Os dois entram juntos.

---

## ADR-014 — Superfícies competem por ordem, não por espaço

**Contexto.** Banner de conta, banner de cota, card de onboarding e nudge de
feedback queriam todos o topo da tela.

**Opções.** Empilhar todos; escolher por ordem fixa de precedência.

**Decisão.** `acesso > cota > onboarding > nudge`. O nudge só renderiza com nenhuma
superfície de onboarding ativa. Banner de cota só com acesso pleno. Store
module-scope é exceção para páginas append-only de log sob CTA, não padrão geral.

**Guard.** Nova superfície entra na hierarquia explicitamente. Duas faixas
simultâneas no topo é regressão de UX, não detalhe estético.

---

## ADR-015 — O banco é espelho; o provedor é a verdade da conexão

**Contexto.** Organizações apareciam como conectadas no banco enquanto a instância
real estava fechada por sessão removida. A UI mentia e o diagnóstico ficava confuso.

**Opções.** Confiar no status persistido; reconciliar periodicamente contra a lista
de instâncias do provedor.

**Decisão.** Status de conexão no banco é **espelho**. Conferência e correção vêm
do provedor (`fetchInstances` + estado real da sessão). Reconectar é ato de gestão;
o espelho é atualizado, não adivinhado.

**Guard.** Nunca inferir "está conectado" só pelo banco ao diagnosticar. Cruzar
sempre: nome da instância ↔ org ↔ token ↔ estado real. Divergência encontrada →
alinhar o espelho e registrar o caso em `doc/private/`.

---

## ADR-016 — Documentação em duas camadas, com privado fora do git

**Contexto.** Um único arquivo acumulou estado atual, histórico de testes, dúvidas
resolvidas e valores sensíveis (tokens, ids de aplicação, IPs, telefones, nomes).
A verdade vigente ficou enterrada sob camadas de versões superadas — e o arquivo
não podia ser versionado com segurança.

**Opções.** Manter o diário completo; apagar o histórico; separar presente e
porquê, com material sensível isolado.

**Decisão.** Três artefatos: **Handbook** (como funciona hoje, declarativo),
**Decisions Log** (por que foi feito assim, com guard de regressão) e **README**
(índice e política). Ambos versionados, redigidos com placeholders. Autópsia de
incidente, mapa de credenciais e dados de testers ficam em `doc/private/`, ignorado
pelo git. Logs de terminal, queries de diagnóstico e tentativas numeradas são
descartados.

**Guard.** Antes de commitar `doc/`, rodar o grep de padrões sensíveis do README.
Ao registrar um incidente aqui, escrever a **lição** (sem nomes, números, tokens ou
janela horária real); a autópsia completa vai para o privado. Contradições internas
do texto antigo (manifest, gate de ambiente, troca de tier, política de cota,
prorrateio) foram resolvidas em favor da versão com evidência — não reintroduzir a
versão superada por ela "estar escrita na doc".

# Engineering Handbook — Flux

Manual de engenharia do Flux: o que o sistema é, como está construído e como
operá-lo. Documento **declarativo** — descreve o estado vigente, não a jornada até
ele. O "porquê" das escolhas não óbvias está em [`DECISIONS_LOG.md`](./DECISIONS_LOG.md).

---

## 0. Como ler este manual

- **Fonte da verdade:** código no disco + comportamento observado. Este texto é
  mapa, não lei. Divergiu → corrija o texto na mesma sessão.
- **Sem valores reais:** todos os identificadores são placeholders. Valores vivem
  em `doc/private/` (fora do git) e no gerenciador de env.
- **Status:** ✅ implementado com evidência · 🟡 código pronto, runtime a validar ·
  ⏸️ diferido por decisão · 🔭 evolução por gatilho de escala.
- **Mapa de arquivos:** `flux.md`. Aqui não há árvore de diretórios (anti-drift).

---

## 1. O produto

Flux é uma plataforma web de **atendimento compartilhado**: mensagens de WhatsApp
viram demandas numa fila única, com responsável, estado, prioridade, prazo e
histórico auditado. Público-alvo: PMEs brasileiras que atendem por um número
compartilhado entre várias pessoas.

**Papéis dentro da organização**

| Papel | Escopo |
| :-- | :-- |
| `owner` | Tudo, inclusive exclusão da org e gestão de plano |
| `admin` | Igual ao owner, exceto ações owner-only (excluir org) |
| `gerente` | Convida/aprova membros, distribui, acompanha tudo; sem Configurações |
| `operador` | Atende (suas + órfãs), assume, responde; vê Fila/Dashboard/Alertas/Equipe |
| `agente_ia` | Papel técnico de automação; **não pode concluir** demanda (revisão humana) |

**Topologia de canal (decisão permanente):** 1 organização = 1 canal WhatsApp =
1 instância Evolution, nomeada `org_<orgId>`, em **todos** os tiers. Canais futuros
(Instagram, Telegram, e-mail) são *tipos* distintos, nunca instâncias extras de
WhatsApp. Consequência: cota de instância não é cota de tier. Ver ADR-010.

---

## 2. Stack e infraestrutura

| Camada | Tecnologia | Observações |
| :-- | :-- | :-- |
| App | TanStack Start + Router + Query, React, Tailwind v4, shadcn/Radix | Runtime Node na Vercel |
| Dados/Auth/Storage/Realtime | Supabase (Postgres + GoTrue + Storage) | RLS em todo o schema |
| Canal WhatsApp | Evolution API (Baileys) em VPS própria | Fora do repo do app |
| Pagamentos | Mercado Pago — assinaturas recorrentes (`preapproval`) | Checkout hospedado, zero PCI |
| Hospedagem | Vercel (plano Hobby) | Cron limitado a 1×/dia |

**Domínios e fluxo de rede**

```
Cliente → https://<dominio-apex>            (app; host canônico = apex)
Gateway MP → https://www.<dominio>/api/public/mp/webhook?env=test|prod
Evolution  → https://<dominio-apex>/api/public/ingest/wht_<token>
App        → https://<host-evolution>       (envio de mensagens/mídia)
```

- `www` é **obrigatório** nas URLs cadastradas no gateway de pagamento: o redirect
  308 do apex quebrava a entrega de webhook.
- Auth (Supabase/Google): redirects cadastrados para apex (`/auth`, `/app`) +
  localhost na porta real de dev. Callback OAuth é o nativo do Supabase
  (`https://<project-ref>.supabase.co/auth/v1/callback`).
- Túnel/ngrok só em dev local (webhook exige HTTPS).

**Variáveis de ambiente (nomes, nunca valores)**

```
VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY   # client
SUPABASE_SERVICE_ROLE_KEY                    # server-only
APP_URL                                      # base pública
EVOLUTION_BASE_URL / EVOLUTION_API_KEY       # canal
MP_ACCESS_TOKEN                              # fallback do gateway
MP_ACCESS_TOKEN_TEST / MP_ACCESS_TOKEN_PROD  # opcionais; mpTokenFor(liveMode)
MP_WEBHOOK_SECRET                            # HMAC (única)
CRON_SECRET                                  # Bearer do endpoint de cron
```

**CSRF:** middleware aplicado em `src/start.ts`, filtrando `handlerType === 'serverFn'`.

---

## 3. Mapa de responsabilidades e convenções

- `createServerFn` **só** em `src/lib/**`. Rotas orquestram; não definem server fn.
- Arquivo novo nasce em **pasta de domínio** (`lib/billing/`, `lib/demandas/`,
  `lib/feedback/`, `lib/platform-admin/`). Raiz de `lib` só para cross-cutting
  (`utils`, `friendly-error`, `error-capture`, `theme`).
- Rota com componentes próprios = **pasta + `route.tsx`**; subpasta `-components/`
  (prefixo `-` é ignorado pelo gerador). `routeTree.gen.ts` é gerado — nunca editar.
- **Route id de layout aninhado** = caminho completo **com o arquivo**
  (`/platform_admin/_protected/_x/x`); a index leva **trailing slash**
  (`/platform_admin/_protected/_x/x/`). Id "só da pasta" quebra a tipagem de rotas.
- Módulos pesados de backend (processors batch, service-role direto) usam sufixo
  **`.server.ts`** e são consumidos por rota API pura — nunca importados, mesmo
  indiretamente, por código client-side.
- Config visual de componente global mora no wrapper próprio (ex. toaster), nunca
  em `__root.tsx`.
- Casts cirúrgicos (`as never` / `as any`) existem só onde o gerador de tipos do
  Supabase não cobre jsonb/params nullable. São exceções localizadas, não padrão.

---

## 4. Diretrizes permanentes

### 4.1 Cache e busca de dados ("ponto de equilíbrio")

Defaults vivem **uma vez** no `defaultOptions` do QueryClient, com o router alinhado:

```
retry: 0 · refetchOnWindowFocus: false · keepPreviousData
```

- Conteúdo pesado (logs, auditoria, relatórios) carrega **sob demanda**, por CTA
  explícito — não no mount.
- Pós-escrita, mutations do portal atualizam o cache local (`setQueryData` /
  `setQueriesData`). Refetch de rede só quando o resultado não é determinístico
  localmente (estado derivado de view, agregados do banco).
- Memo server-side de 60s por org para leituras quentes (acesso, flags, quota,
  tiers, tenants), invalidado na escrita.
- **Exceção consciente:** páginas *append-only* de log/auditoria podem usar store
  module-scope + fetch imperativo dentro do handler de clique, com filtros em
  cascata e "carregar mais" explícito. F5 zera a sessão. É o caso dos logs de
  webhook; não é licença geral.

### 4.2 Layout

- Nenhuma superfície nova em desktop usa card 100% empilhado: toda aba nasce em
  **grid de colunas** (padrão Atendimento/Macros: acervo + editor).
- Duas línguas visuais que não se misturam: **superfícies de marca** (auth, hub de
  orgs, wizard) em slate fixo com escopo `dark` forçado; **superfícies de produto**
  nos tokens de tema (light/dark/corporate).
- Cores sempre por token (`--state-*`, `--pill-*`), nunca paleta hardcoded — os
  três temas precisam continuar coerentes.
- Scroll horizontal com affordance: faixa rolável + fade degradê na borda + snap.

### 4.3 RBAC em 3 camadas (defesa em profundidade)

1. **UI** esconde o link/botão pelo papel.
2. **Rota** redireciona quem não tem papel (URL direta não abre).
3. **Servidor** valida de novo (`assertMember` / `assertOrgAdmin` / guards de
   billing). Autoridade final é sempre do servidor — a UI é conveniência.

### 4.4 Auditoria

- Toda ação do platform admin passa por `adminAction()`, que grava
  `admin_audit_log` com `outcome: ok|error` **sempre** (erro também é auditoria).
- `admin_audit_log` é imutável por trigger (update/delete levantam exceção); RLS
  default-deny.
- Acesso ao portal grava `portal_accessed` com dedupe de 15min (refetch não polui).
- Histórico de demanda tem **fonte única**: trigger no banco. Insert manual de
  evento de atribuição foi removido (gerava linha duplicada). `actor_id NULL` é a
  assinatura de atribuição automática.

### 4.5 Contenção de ruído

- Eventos utilitários do canal (presence, typing, acks, status de conexão) e
  descartes silenciosos **nunca** chegam à tabela de logs de entrega. Só pontos de
  valor são instrumentados.
- Binários e URLs assinadas passam por redator antes de qualquer log.
- Escudos em memória no ingest (memo de token, janela de dedup, throttle de
  `last_used_at`) com o dedup de banco preservado como verdade entre instâncias.
- Monitoramento por **delta**, nunca acumulado: duas leituras de
  `pg_stat_statements` filtradas nas tabelas quentes; alerta se o delta passar de
  ~1k calls/hora em horário comercial.

---

## 5. Ingest de WhatsApp

Rota: `POST /api/public/ingest/$token`. Contrato: **responder 200 rápido** e nunca
derrubar o webhook por falha acessória; erro real devolve 5xx para o retry do
provedor preservar o dado.

**Ordem dos escudos**

1. Resolve o token → org (memo 60s). Token inválido → 200 + log `auth_failed`.
2. Parse/validação do payload. JSON quebrado → `invalid_payload`; schema rejeitado
   → `validation_failed`.
3. Descartes silenciosos: grupos com `allow_group_ingest = false`; eventos
   utilitários; `contacts.update` bem-sucedido.
4. **Gate de acesso** (view `org_access_effective`): `readonly`/`blocked` → 200
   `ignored account_<state>` + log `account_gated`.
5. Resolução de contato (mais antigo em caso de múltiplos matches — nunca
   `maybeSingle` sobre um `.or()` que pode casar 2+).
6. **Gate de cota de mensagens** (§9).
7. Dedup por `metadata->>'message_id'` → 200 `{ duplicate: true }`.
8. **RPC `ingest_upsert_demand`** — get-or-create atômico com advisory lock
   transacional por (org + contato). Devolve `created: true|false`. Ver ADR-001.
9. Evento `message_in` + preview/`last_message_at` na demanda.
10. **Assignment automático** somente no ramo `created = true`, dentro de
    try/catch (automação nunca derruba o webhook).

**Mídia recebida:** `normalize()` reconhece imagem/áudio/vídeo/documento/sticker;
busca o base64 no provedor, grava em bucket **privado** com upsert, persiste thumb
+ duração + bytes. Falha de mídia grava `metadata.media_failed` e segue. URLs
assinadas são geradas **na leitura** (`getDemanda`, 1h) — nenhuma coluna de URL
assinada existe no schema, então persistir URL que expira é impossível por desenho.

**Grupos:** nome real vem do *subject* do grupo, buscado sob demanda quando o nome
salvo é genérico; `contacts.update` **nunca** aplica `pushName` em JID `@g.us` (o
provedor manda o nome do último participante, o que renomeava o grupo a cada
mensagem). Autoria da bolha em grupo = `metadata.participant_name`; o nome do grupo
aparece só na fila/header/aba Contato.

**Assignment:** pool = apenas `operador`. Modos `round_robin` (pointer + guard de
race com `UPDATE … RETURNING`, 1 retry) e `least_busy` (empate por menor user_id).
Guard `assignee_id IS NULL` nunca sobrescreve atribuição manual. Pool vazio →
demanda fica órfã + warn. Default para **orgs novas**: ligado em `round_robin`;
orgs existentes mantêm a escolha.

**Conexão é espelho, não verdade:** o status em `whatsapp_settings` pode divergir
da instância real. Conferência periódica por `fetchInstances` é o caminho de
reconciliação. Ver ADR-015.

---

## 6. Fila e detalhe da demanda

**Abas (escopos permanentes):** `Fila` · `Minhas` · `Órfãs` · `Atrasadas`.

- Regra server-side **sem bypass**: operador na aba Fila vê apenas suas + órfãs;
  gestor vê tudo. Escopo é **foco**, não confidencialidade — abrir demanda de colega
  por link direto é permitido (valida membership, não dono).
- Contagens das 4 abas por *head counts* independentes da paginação e do escopo ativo.
- Ordenação: **atividade pura** = `max(last_message_at, updated_at)` desc. A mesma
  chave ordena no servidor e alimenta o horário exibido no card — posição e data
  nunca discordam. Atrasadas **não** sobem ao topo; vivem inline com sinalização e
  têm aba própria.
- Paginação: **limit crescente com offset 0** (snapshot único por query) + sentinela
  de rolagem, teto rígido alinhado ao máximo do schema de entrada. Isso elimina o
  bug de páginas cacheadas em momentos diferentes.
- Não-lidas por usuário via tabela de views: dot discreto no avatar + **contraste
  passivo** no card (não lida = superfície elevada/bold; lida = afundada/pesos
  normais). Sem contador numérico.
- Toolbar: componente controlado extraído; o route é orquestrador. Abas em
  **texto** numa faixa horizontal única rolável (abas + ações deslizam juntas),
  com fade de affordance. Busca/filtro/ações secundárias em popover/menu.
- Vazio contextual: filtro ativo → mensagem de filtro; canal desconectado →
  onboarding com CTA para quem pode configurar, aviso neutro para os demais;
  conectado e vazio → "aguardando a primeira mensagem".

**Detalhe** (`/fila/demandas/$id`, rota aninhada dentro da fila): header compacto
(avatar + nome · telefone copiável + badge do canal + fechar), histórico com
rolagem própria e auto-scroll, composer e trilho de propriedades em abas
(Demanda / Contato / Notas). O trilho não renderiza no mobile.

- **Composer:** alterna WhatsApp/Interno; textarea que cresce; emoji picker
  próprio (inserção no caret); macros por gatilho `/`; anexo com preview (1 por
  mensagem, teto de 3 MB por causa do limite de body × inflação do base64);
  gravação de áudio com STOP explícito e preview antes do envio.
- **Áudio:** containers aceitos pelo WhatsApp são preferidos (`audio/mp4`,
  `audio/ogg;codecs=opus`); webm só como fallback legado, com aviso. Áudio gravado
  no navegador não traz duração no header — o player corrige o `Infinity`.
- **Estabilidade de mídia:** `StableAudio`/`StableImg` congelam o src no mount e a
  key vem do caminho estável do objeto — refetch não recria player no meio da
  reprodução.
- **Citação:** snapshot em `metadata.quoted` nos dois caminhos (interno e
  WhatsApp); citação nativa enviada ao provedor e, se recusada, reenvia sem quote
  (a resposta nunca falha por causa da citação).
- **Excluir demanda:** link discreto, confirmação por digitação do protocolo,
  owner/admin only, com guard idêntico no servidor.

**Escala (🔭 gatilhos, não dívida):** ordenação/paginação hoje em memória é
adequada ao volume. Migrar para colunas geradas + índices quando: >5.000 linhas por
org, P95 da listagem >500ms consistente, RAM >256MB em pico, ou heap OOM nos logs.
Plano: coluna de atividade + predicado de atraso, índice principal de atividade e
índice parcial só de atrasadas; contagens já estão em head counts.

---

## 7. Configurações do tenant

Rota em abas (Geral · Canais & Integrações · Atendimento · Macros · Financeiro),
restrita a owner/admin nas 3 camadas.

- **Identidade:** nome editável + logo (bucket público, ≤2 MB). **Slug imutável**,
  exibido somente-leitura.
- **Zona de perigo:** exclusão owner-only, confirmação por nome/slug revalidada no
  servidor via RPC de cascade (netos → filhos → org em uma transação).
- **Canais:** painel de conexão QR é **fonte única** compartilhada com o wizard.
  Teto de 3 renovações automáticas do QR com aba visível; pausa em background;
  estado expirado com botão manual. Em modo compacto nasce em idle (sem loader).
- **Grupos:** opt-in. Default OFF no banco; ativação exige `acknowledged: true`
  validado no servidor + modal de aviso (volume + dado de terceiro). Desativação
  imediata. Ver ADR-011.
- **SLA de inatividade:** regra por org no banco (opções 1h/4h/8h/24h/48h/7d,
  default 24h). Autosave com revert + toast em erro. O servidor aplica a regra
  quando chamada sem override → badge nunca diverge; SLA desligado → badge some e
  nenhuma query roda. Teto de 7 dias é decisão de produto: acima disso é ciclo de
  vida, não SLA.
- **Distribuição automática:** switch + 2 modos com autosave (§5).
- **Macros:** master-detail (acervo com busca + editor), prefixo `/` fixo,
  contador, exclusão em 2 passos. CRUD completo aqui e picker inline no composer.
- **Financeiro:** plano ativo, CTAs de assinar/trocar/cancelar, banner de troca
  pendente, histórico de faturas e chave Pix da empresa (usada pelo composer para
  montar mensagem de cobrança).
- **Onboarding:** wizard de **etapa única** (conectar WhatsApp). Auto-abre só
  quando: sem conexão E owner/admin E não dispensado E `everConnected = false` E
  não em `connecting`. `connected_at` é marca histórica e **nunca** é zerado no
  disconnect (ADR-012). Dispensa controla apenas o auto-abrir; o card de setup na
  fila persiste enquanto desconectado.

---

## 8. Billing — Mercado Pago

Modelo híbrido: **o produto é a fonte da verdade do acesso; o gateway é a fonte da
verdade do pagamento.** Ledger interno espelha o gateway via webhook + pull.

### 8.1 Ledger

| Tabela | Papel |
| :-- | :-- |
| `tiers` | Catálogo (`code` PK, `limits` jsonb, `price_cents`) — editável pelo portal |
| `subscriptions` | 1 viva por org (unique parcial em active/grace/past_due); períodos; ids do gateway; flag de cancelamento pelo usuário; linhagem de troca |
| `invoices` | Espelho de cobranças; `mp_payment_id` UNIQUE NOT NULL = âncora de idempotência; vínculo ao evento de origem |
| `billing_events` | Ledger de entrada; `mp_event_id` unique (dedupe); topic/action/live_mode/payload/status/attempts |
| `billing_checkout_intents` | Âncora de criação quando o preapproval não carrega referência externa; `transition_id` marca troca |
| `tier_transitions` | Estado da troca de plano (pending/completed/expired) + cancelamento legado |
| `billing_cron_config` | Kill-switch persistente + resumo da última execução |
| `billing_health_metrics` | Saúde do pipeline para o dashboard |

RLS default-deny nas tabelas de billing (service role escreve; cliente **não** lê
direto — sempre via server function com gate).

### 8.2 Matriz de acesso (view única)

`org_access_effective` deriva o nível:

| Situação | Nível |
| :-- | :-- |
| trial vigente · subscription `active`/`past_due` · `canceled_by_user` dentro do período pago | `full` |
| `grace_period` | `readonly` |
| `suspended` · `canceled_by_dunning` · `canceled_by_user` após o período · trial expirado + 7d | `blocked` |

Sem subscription, replica a derivação de trial (`trial_ends_at`). `canceled_by_upgrade`
é histórica e nunca reativa. Um único helper (`resolveAccountAccess`, memo 60s/org)
alimenta ingest, envios, criação, banner e portal — mesma matriz em todo lugar
(ADR-009). Trial é benefício único de onboarding: expirado, não retorna.

**Semântica de enforcement:** `readonly` = responde demandas existentes, não recebe
mensagens novas nem cria demandas. `blocked` = tudo bloqueado. Envio ativo nunca é
punido por cota.

### 8.3 Webhook receiver

- Corpo lido **cru** antes do parse (HMAC depende dos bytes originais).
- Exige `x-signature` e `x-request-id`.
- **Manifest vigente:** `id:{data.id};request-id:{x-request-id};ts:{ts};`
  — ponto-e-vírgula **com trailing**, `data.id` em lowercase, chave interpretada
  como UTF-8. `data.id` vem da **query** (com fallback), não do body. Ver ADR-003.
- Dedupe por **notification id** (`payload.id`), não pelo id do recurso: o mesmo
  preapproval gera notificações distintas ao longo do ciclo (ADR-002).
- `live_mode` ausente no payload é derivado do `?env=`. O gate `env × live_mode` é
  **observacional** (registra warning, não rejeita evento legítimo).
- Eventos com HMAC inválido são persistidos como `ignored` para auditoria.
- O receiver **aguarda** o processor (`await`) — fire-and-forget congela a promise
  no serverless (ADR-004). Ele não inventa estado de assinatura.

### 8.4 Processor

```
evento received → pull do recurso no gateway → resolver org → transição
→ upsert subscription → consumir intent (se criação) → sweep limitado → mark
```

- **Resolução de org: existing-first.** Subscription existente é a fonte para
  eventos de ciclo de vida; referência externa/intent só na **criação**, janela de
  24h (ADR-005).
- Transição pura: `authorized` → active (+períodos) · `paused` → grace ·
  `cancelled` + flag do usuário → canceled_by_user, senão canceled_by_dunning ·
  `pending`/desconhecido → nada (retry, nunca inventa estado).
- Pagamento autorizado ancora pelo preapproval; se a subscription ainda não existe,
  o evento espera (cron/sweep). Aprovado + subscription já ativa = **renovação**:
  refresh leve do preapproval para atualizar períodos, non-blocking (falha do
  refresh não desfaz o pagamento; reconciliação diária corrige o resíduo).
- Sweep de pagamentos: janela de 2h, cap de 10, filtrado pelo preapproval recém-ancorado.
- Zumbi-gate: retry mantém `received` e incrementa `attempts`; acima do teto fecha
  como `ignored/retry_exhausted`. Mark final com claim condicional
  (`.eq('status','received')`) evita corrida inline × cron.
- Troca de plano: detecta a transição e chama a RPC atômica (§8.6). Eventos tardios
  da subscription substituída são ignorados.

### 8.5 Primeira compra e cancelamento

- Checkout hospedado (`init_point` do plano). Antes de retornar a URL, insere um
  intent `pending` (falha no insert é warn, não bloqueia o checkout).
- **A criação da subscription pertence ao processor.** O callback de redirect é UX
  + reconciliação síncrona auxiliar; ele resolve a org pelo mesmo resolver e
  aguarda o processamento. Página de sucesso dedicada, e o auto-open do onboarding
  tem exceção para essa rota (não sequestra o pós-checkout).
- Cancelamento pela UI seta `cancel_requested_by_user = true` **antes** de cancelar
  no gateway — é isso que distingue cancelamento voluntário de dunning.
- Corrida callback × webhook na criação é esperada e segura: a constraint de
  assinatura viva impede duplicata; um caminho vence, o outro falha sem dano.

### 8.6 Troca de plano (upgrade/downgrade)

Não existe endpoint nativo de troca. O modelo é **novo preapproval + cancelamento
do antigo**, com acesso contínuo:

```
pedido de troca → tier_transition pending (expira em 24h)
               → intent COM transition_id → URL do plano no gateway
               → subscription antiga SEGUE active (acesso preservado)
               → aprovação → webhook → processor resolve a transição
               → RPC atômica (advisory lock por org):
                   antiga → canceled_by_upgrade
                   nova   → active (previous_subscription_id = antiga)
                   transição → completed
                   cancelamento legado → pending
                   intent → consumed
               → cron cancela o preapproval antigo no gateway (retry/backoff)
```

Quem fica `pending` é a **transição**, nunca a subscription — isso evita estado
ambíguo e buraco de acesso. A troca usa o **mesmo mecanismo da primeira compra**
(URL do plano), não criação via API: a API exigia cartão server-side/e-mail do
pagador e colidia com identidade real×teste (ADR-006). SQL nunca chama a API do
gateway; só audita e reencaminha retry.

**Prorrateio não é implementado:** a troca abre ciclo cheio no plano alvo. Downgrade
com uso acima do teto do plano alvo completa normalmente — membros não são
removidos, o acesso não cai; os gates passam a bloquear **novas** adições acima do
limite.

### 8.7 Faturas

Ingestão assíncrona pelo cron (fase de invoices) a partir da busca de pagamentos
autorizados; upsert idempotente por `mp_payment_id`. Leitura para a UI por server
function com gate de membership + memo 60s, hook dedicado com `staleTime` alinhado.
Status do gateway mapeado para o enum interno; cobrança recorrente futura aparece
como agendada até ser efetivamente debitada. `billing_event_id` é a chave mestra de
troubleshooting financeiro.

Endpoints do gateway oscilam entre slash e underscore na documentação oficial —
**a verdade é o comportamento empírico**; os caminhos usados aqui foram confirmados
por chamada real (busca de planos e de pagamentos autorizados com underscore).

### 8.8 Cron (rede de segurança)

Rota API pura protegida por Bearer, módulo `.server.ts`, kill-switch persistente
controlado pelo portal. Plano Hobby limita a 1×/dia (`0 0 * * *`); o portal tem
trigger manual imediato.

| Fase | Faz |
| :-- | :-- |
| 1 | Drena eventos presos (`processPendingEvents`) |
| 2 | Reconciliação reversa: puxa preapprovals vivos e corrige o banco quando o webhook falhou (pula históricos de troca) |
| 3 | Manutenção de trocas: expira transições vencidas; cancela preapprovals legados com retry/backoff e marca para ação manual após o teto |
| 4 | Reconcilia faturas |

Webhook é gatilho; **pull é verdade**. O cron não substitui o caminho feliz — ele
impede acúmulo silencioso.

---

## 9. Cotas e enforcement

Duas cotas por tier: **operadores** e **mensagens/mês**. Instância WhatsApp é 1 em
todos os tiers (§1).

**Operadores:** contrato TS central (`tier-contracts.ts`) alinhado ao banco; o
servidor valida o limite **antes** de criar convite; a UI mostra barra de
capacidade e CTA de upgrade.

**Mensagens:** helper de quota com
- **janela = período de cobrança** (subscription viva → período atual; trial →
  janela do trial; sem âncora temporal resolvível → *fail-open*, não enforce e loga);
- **teto lido do banco em runtime** (`tiers.limits`), porque o portal edita tiers —
  constante TS driftaria silenciosamente (ADR-008);
- contagem derivada dos eventos de mensagem (zero migration/coluna dedicada);
- memo 60s/org.

**Política no estouro:** **todo** recebimento pausa até o próximo ciclo. Envio,
histórico e criação manual seguem liberados. Estouro de cota **não suspende** a
conta — suspensão é gatilho de inadimplência. Não há exceção de "continuação por
demanda aberta": ela transformava a cota em queijo suíço (ADR-007).

Alertas escalonados 80/95/100% in-app, no composer, com hierarquia definida (§11).
Observabilidade reusa a action de gate do ingest com metadata estruturado.

🔭 Gatilho de escala: P95 do COUNT >100ms ou >~50k eventos/mês por org → índice
parcial nos eventos de mensagem ou coluna dedicada. O helper isola a troca;
consumidores não mudam.

---

## 10. Platform Admin

Portal em `/platform_admin`, no mesmo domínio, com login exclusivo (email+senha),
shell próprio e **gate de autorização** (`platform_admins` ativo). Isolamento no
MVP é por gate + audit imutável + shell/funções separadas; separação física de
cookie/subdomínio está adiada.

- **Anti-congelamento:** redirect para o login acontece em `useEffect` com circuit
  breaker de hops e tela de recuperação. Nunca `<Navigate>` em fase de render.
- **Papéis reais** (`ROLE_ACTIONS` + `assertRole`): superadmin (tudo), support
  (operações de usuário), billing (leituras + feedback), viewer (leitura). A matriz
  é imposta no backend; a UI esconde botões pelo papel da sessão cacheada.
- **Convites de admin** com dois caminhos (e-mail novo → cria conta; existente →
  promove), seletor de papel, revogação em 1 clique distinguível de aceite. Script
  de provisionamento fica só como bootstrap/emergência.

**Páginas vivas**

| Página | Conteúdo |
| :-- | :-- |
| Dashboard | Agregados + contagem de auditoria |
| Tenants | Ciclo de vida (trial/grace/suspensão/grandfather), membros, abertas, **receita realizada L30D** e **MRR projetado**, ações por linha |
| Usuários | Lista cross-tenant com busca paginada, detalhe em abas, suspender/reativar, remover de org, link de recuperação, promover |
| Logs de webhook | Filtros em cascata sob demanda, detalhe com payload redigido |
| Feature flags | CRUD + overrides por org + simulador de tenant com regra vencedora |
| Tiers | Catálogo editável (nome, posição, preço, limites) |
| Billing Health | Eventos, zumbis, kill-switch do cron, histórico de execuções |
| Feedback | Média, distribuição, %PMF vs meta, fila de follow-ups (§11) |

**Ações críticas de assinatura** (🟡 código completo, validação de runtime pendente):
forçar cancelamento (gateway primeiro, depois estado local + audit forense) e
override manual de tier (**local**, com aviso obrigatório de divergência até a
próxima reconciliação — a RPC de troca exige preapproval novo real, que só nasce
via checkout do pagador). Ambas desabilitadas sem subscription viva. Receita
projetada vem de batch próprio nas subscriptions vivas, nunca do fallback de tier.

**Feature flags:** precedência fixa — kill-switch → override por org → intersecção
de tags → rollout % determinístico → default. Cada fase dona registra sua flag com
`default_state` igual à realidade atual **e** wireia o gate (assert server + gate
client) no mesmo PR (ADR-013). Propagação: até ~5min no cliente, 60s no memo server.

---

## 11. Feedback de produto

Domínio: **escutar** o usuário. Zero ferramenta externa paga — tudo na stack atual.

- **Schema:** tabela de feedbacks com CHECKs (nota 1–5, tags, comentário ≤1000,
  PMF, surface), FKs com `ON DELETE SET NULL`, índices + índice parcial de
  follow-ups; tabela de estado do nudge por usuário. RLS: insert/delete/select da
  própria linha + leitura por admins ativos; **sem policy de update** (correção de
  follow-up é campo específico via server fn auditada).
- **Widget:** item no menu do usuário (desktop + mobile), gateado por flag; dialog
  com estrelas, chips dinâmicos por nota (máx 3), pergunta PMF, comentário com
  rascunho em sessão, opt-in de follow-up e link para a política. Submit com
  membership + assert server-side da flag + rate-limit + rota normalizada
  (uuids → `*`) + snapshot do tier.
- **Nudge contextual:** dispara após marco de uso real, no máximo 1 vez por
  usuário, com dispensa persistida; elegibilidade calculada no servidor.
- **Hierarquia de superfícies (regra):** `acesso > cota > onboarding > nudge`.
  O nudge só aparece com nenhuma superfície de onboarding ativa (ADR-014).
- **Dashboard admin:** cards (média, distribuição, %PMF com marcador da meta, fila
  de follow-ups), tabela densa com filtros e comentários expansíveis, paginação
  nativa com contagem exata. Fechar follow-up é auditado e idempotente por
  predicado; badge de pendentes na sidebar.
- **LGPD:** a política pública declara os dados de feedback, a finalidade, a base
  de consentimento para follow-up, a retenção e o caminho de exclusão — publicada
  **antes** de alargar a coleta além dos testers.

🔭 Calibração dos marcos do nudge e dos filtros do dashboard com atrito real de
cliente: tarefa registrada, não bloqueio.

---

## 12. Documentação e enablement

Domínio: **ensinar** o usuário. Tour de overlay foi descartado (âncoras quebram a
cada refactor; produto multi-papel; tour ensina uma vez, documentação responde
para sempre).

- **`/ajuda`** pública, orientada a tarefas: mapa "onde fazer o quê" (tarefa →
  caminho → papel mínimo), índice em chips, seções por conceito. Navegação
  contextual: logado volta direto ao trabalho; anônimo vê entrar/testar; parâmetro
  de origem aceita **apenas** caminho interno sob `/app` (anti open-redirect).
- **InfoTips** nos conceitos que geram confusão: escopos da fila, estado ×
  prioridade × prazo, SLA de inatividade × prazo individual, grupos opt-in, cota de
  mensagens, papéis. Links de empty state apontam para a seção certa do guia.
- **Copy alinhada ao produto:** grupos "em preparação"; default da distribuição
  para orgs novas; estouro de cota ≠ suspensão; feedback documentado.
- ⏸️ Checklist de ativação dirigido por estado e padrão "novidades por fase":
  gatilho pós-primeiro-cliente, priorizados pelo atrito observado.

---

## 13. Runbook

### Deploy

1. `npm run dev` regenera a árvore de rotas — nunca editar o arquivo gerado.
2. Portões antes de subir: `npx tsc --noEmit` limpo + build limpo + smoke da área tocada.
3. Variáveis no painel da Vercel; mudança de env exige redeploy.
4. Migration: aplicar via CLI a partir do workspace local; regenerar tipos;
   conferir por radiografia (constraints/índices/policies) antes de confiar.

### Cron de billing

- Automático 1×/dia (limite do plano). Trigger manual no portal para operação
  imediata.
- Kill-switch persistente: manter ligado em produção; desligar só em incidente.
- Verificação diária sugerida: trocas concluídas devem ter o cancelamento legado
  confirmado; eventos presos devem drenar; zumbi mais antigo abaixo do limiar de alerta.

### Higiene de ambiente

- Intents de checkout pendentes muito antigos: remover (a janela de 24h já os
  ignora no processamento).
- Eventos `ignored` de aplicações órfãs do gateway (HMAC mismatch permanente):
  remover — são auditoria sem valor operacional.
- Confirmar que nenhuma subscription aponta para preapproval de teste antes de
  operar com cliente real.
- Orgs de teste: trial no futuro ou marcadas como grandfathered.
- Instâncias de canal sem org correspondente: candidatas a remoção no provedor
  (libera RAM); isso **não** apaga histórico no banco.

### Monitoramento

| Sinal | Onde | Limiar |
| :-- | :-- | :-- |
| Delta de calls nas tabelas quentes | `pg_stat_statements` (duas leituras) | >~1k/hora em horário comercial |
| Zumbi mais antigo do billing | dashboard de saúde | >15min |
| P95 da listagem da fila | métricas da hospedagem | >500ms |
| Linhas por org | contagem no banco | >5.000 |
| `env_mismatch` do webhook | logs | investigar nos primeiros dias de qualquer mudança de credencial |

### Rollback (plano escrito, ⏸️ ensaio não executado)

1. Pausar entrega de webhooks no painel do gateway.
2. Reverter variáveis de ambiente na hospedagem.
3. Manter o banco intacto (isolar por flag/view, não deletar).
4. Redeploy de tag estável.
5. Reativar webhooks de teste e validar recuperação.

---

## 14. Estado de validação e o que está fora do caminho crítico

### Homologado com evidência (sandbox/produção de teste)

✅ Ingest atômico sob rajada · mídia recebida/enviada · gates de acesso e de cota ·
primeira compra → subscription ativa → fatura → cancelamento voluntário ·
troca de plano atômica (inclusive sob falha de pagamento e reprocessamento) ·
HMAC válido · cron com reconciliação reversa · portal admin com auditoria ·
feedback (schema/widget/nudge/dashboard) · documentação pública.

### 🟡 Código completo, runtime a confirmar

- Escrita de `past_due` e `suspended` pelo processor (capacidade existe no schema e
  na view; nenhum handler foi observado produzindo esses estados).
- Renovação automática observada em ciclo real (hotfix implementado).
- Ações admin de assinatura (forçar cancelamento / override) executadas de ponta a ponta.
- Smokes de runtime do feedback (dispensa persistida pós-refresh; surface do nudge;
  matriz de papéis + linha de auditoria).

### ⏸️ Diferido por decisão de produto — homologação em produção do gateway

A etapa de virar a chave para a conta produtiva real do gateway está **fora do
caminho crítico atual**, por decisão registrada. Ela cobria: seed dos planos na
aplicação real, cadastro das URLs de webhook de produção com o secret
correspondente, matriz de testes com valor real/simbólico (compra, renovação
observada, cancelamento, inadimplência, suspensão, troca), ensaio de rollback e
higiene final do banco.

**Consequências assumidas enquanto estiver diferida:**

- O billing permanece homologado **em sandbox**. Credenciais produtivas não estão
  provisionadas.
- Os itens 🟡 acima continuam sem prova de produção.
- **Gate:** receber pagamento de cliente real depende de retomar esta etapa. Não é
  dívida cosmética — é pré-condição de receita.

**Gatilho de retorno:** decisão de abrir cobrança real, ou primeiro cliente
disposto a pagar. Ao retomar, executar o pacote completo (seed → webhooks → matriz
de testes → ensaio de rollback → higiene), não apenas o seed.

### ⏸️ Outras fases fora do caminho crítico

IA Pro (opt-in com aviso de custo) · dormência (auto-snooze/close com override) ·
notificações proativas de SLA (opt-in por canal) · statuses customizados ·
checklist de ativação e "novidades" · emissão fiscal.

### 🔭 Evoluções por gatilho (não são dívidas)

Ordenação/paginação no banco (>5k linhas/org ou P95 alto) · índice/coluna de cota
(P95 do COUNT alto) · claim otimista de órfãs e visão de carga (10+ operadores) ·
busca ampliada (100+ demandas por operador) · saved views · particionamento dos logs
(~1M linhas) · persistência de avatar em storage próprio · figurinhas no composer.

### Dívidas conscientes registradas

| Item | Natureza |
| :-- | :-- |
| Guard anti-cross-tenant no destino do ingest | Hardening: hoje confia que a instância do payload pertence à org dona do token (ADR-010) |
| Race teórica na resolução de intent por plano | Compartilha a janela da primeira compra; solução limpa exigiria referência externa injetável no checkout, que o gateway não oferece |
| Rótulo "Upgrade" em movimento de downgrade | Cosmético; derivar da posição relativa dos tiers |
| Confirm de downgrade não cruza uso atual × teto do alvo | Produto, não motor |
| Suspensão de login não revoga JWT já emitido | Padrão do provedor de auth; endurecimento via sign-out forçado no ato do ban |
| Relógio/TZ do container do canal divergente | Infra: corrigir NTP/TZ; afeta carimbos de tempo do payload |
| Títulos de página ainda com nome antigo da marca | Sweep cosmético de 1 linha por arquivo |

# STATUS — Flux

> **Este é o único arquivo com "o que está feito / o que falta".**
> O [`ENGINEERING_HANDBOOK.md`](./ENGINEERING_HANDBOOK.md) descreve *como o sistema
> funciona* (arquitetura, estável). O [`DECISIONS_LOG.md`](./DECISIONS_LOG.md) guarda
> *por que foi feito assim*. Estado de entrega/validação **não** se duplica naqueles
> dois: vive aqui.
>
> **Última revisão:** 2026-12-03
> **Regra:** ao fechar/abrir/adiar qualquer item, atualize ESTA tabela na mesma
> sessão. Não marque ✅ sem evidência (log/SQL/observação); código tipado sem prova
> de runtime é 🟡, não ✅.

## Legenda

| Marca | Significado |
| :-- | :-- |
| ✅ | Implementado **e** com evidência (log/SQL/observação em prod ou sandbox declarado) |
| 🟡 | Código completo e tipado; falta prova de runtime |
| ⏸️ | Diferido por decisão de produto, com gatilho de retorno registrado |
| 🔭 | Evolução por gatilho de escala — plano, não dívida |

---

## 1. Entregue com evidência (✅)

| Área | Evidência / observação |
| :-- | :-- |
| Fundação: repo, Supabase CLI, OAuth Google, deploy Vercel, CSRF | build + login + server fns protegidos |
| Domínio próprio + DNS/SSL + redirects de auth | mensagem real → fila em tempo real no domínio novo |
| Ingest atômico (RPC + advisory lock) + dedup por message_id | rajada real = 1 demanda, 2 bolhas; smoke dos 2 ramos |
| Mídia recebida/enviada + bucket privado + signed URL na leitura | imagem/áudio/vídeo/doc persistidos e renderizando |
| Grupos opt-in (ack no servidor) + subject real + autoria por participante | nome de grupo não corrompe; bolha mostra participante |
| Contenção de ruído (groupsIgnore + escudos em memória + filtro na fonte) | delta zero em pg_stat_statements pós-contenção |
| Fila: abas/escopos por papel, ordenação por atividade, paginação snapshot, unread | aritmética dos badges sem drift entre 3 papéis |
| Detalhe: composer (emoji/macros/anexo/áudio), citação, trilho 3 abas, CRM leve | áudio gravado chega e toca no WhatsApp do contato |
| Toolbar da fila em texto, faixa horizontal única rolável | abas + ações deslizam juntas; mockup da landing alinhado |
| Configurações: identidade/logo, slug imutável, zona de perigo cascade, QR fonte única | exclusão owner-only revalidada no servidor |
| SLA de inatividade no banco + distribuição automática (default ON p/ orgs novas) | badge nunca diverge; pool vazio → órfã + warn |
| Onboarding ciclo 1: wizard etapa única, connected_at histórico, QR teto 3× | jornada criar→QR→fila; sem yank pós-desconexão |
| Billing core **em sandbox**: ledger, view de acesso, webhook HMAC, processor existing-first + await, checkout+intent, callback, cancel com flag, troca de tier atômica, faturas, cron 4 fases + reconciliação reversa + kill-switch | compra→active→fatura→cancel; duas trocas consecutivas inclusive sob falha de pagamento; HMAC isMatch:true |
| Cotas: gate de operadores (backend+UI) e de mensagens (política B: pausa só recebimento) + banner 80/95/100 | teto baixado pelo portal barrou message_in sem deploy (banco = fonte em runtime) |
| Platform admin: gate + audit imutável, papéis reais, users cross-tenant + convites revogáveis, flags + simulador, logs de webhook sob demanda, tiers, tenants + MRR, billing health | portal vivo; auditoria ok/error sempre |
| Feedback (Fase 9): schema, widget, nudge, dashboard admin, flag default OFF, `/privacidade` institucional | submit com linha no banco; política publicada antes de alargar coleta |
| Docs (Fase 10.1/10.2): `/ajuda` orientada a tarefas, InfoTips, copy alinhada ao produto | gates rg dos padrões; empty states apontam pro guia |
| Higiene de infra (2026-12-02): estado de conexão no banco ↔ realidade do gateway alinhado; instâncias sem org identificadas | orgs mortas marcadas disconnected; vínculo da org ativa íntegro |

## 2. Código pronto, prova de runtime pendente (🟡)

| Item | O que falta para virar ✅ |
| :-- | :-- |
| `past_due` / `suspended` escritos pelo processor | capacidade existe no schema+view; nenhum handler observado produzindo esses estados. Forçar recusa/dunning e ver log+SQL |
| Renovação automática observada em ciclo real | hotfix implementado (refresh de períodos no pagamento aprovado); aguardar/forçar um ciclo e ver períodos atualizados |
| Ações admin de assinatura (force-cancel / override de tier) | código+guards+tsc limpos; falta o clique real → gateway → bloqueio → linha de audit |
| Confirmação diária do cancelamento legado pós-troca | cron implementado; observar `legacy_mp_cancel_status = canceled` nas transições completed |
| Smokes de runtime do feedback | nudge persiste pós-F5; submit pelo banner grava surface correta; matriz de papéis + linha de audit no dashboard |
| Downgrade explícito E2E + expiração de transição destravando org | motor já suporta; falta a cerimônia de teste num clique real |

## 3. Diferido por decisão de produto (⏸️)

| Item | Gatilho de retorno / consequência |
| :-- | :-- |
| **Homologação do gateway em produção (ex-4.10)** | **Fora do caminho crítico atual por decisão registrada.** Cobre: seed dos planos na app real, webhooks de produção com secret correspondente, matriz real/simbólica (compra, renovação observada, cancelamento, inadimplência, suspensão, troca), ensaio de rollback, higiene final. **Consequência assumida:** billing permanece homologado em sandbox; credenciais produtivas não provisionadas; os 🟡 acima seguem sem prova de prod. **Gate:** receber pagamento de cliente real depende de retomar este pacote inteiro (não só o seed). **Retorno:** decisão de abrir cobrança real ou primeiro cliente disposto a pagar |
| Checklist de ativação (10.3) e "novidades por fase" (10.4) | pós-primeiro-cliente; itens priorizados pelo atrito observado |
| IA Pro (Fase 5), dormência (6), notificações proativas de SLA (7), custom_statuses (8) | cada um com opt-in/flag; entram por critério de negócio |
| Nota fiscal / emissão (4.11) | domínio separado; não bloqueia assinatura |
| Limpeza automática de intents vencidos (4.6 item 5) | volume baixo + janela 24h já filtra; retorno se acúmulo >100/dia ou erros de resolução |
| Refetch automático da UI pós-cancel (4.6 item 6) | descartado (custo×benefício); retorno se feedback real reclamar |

## 4. Evolução por gatilho de escala (🔭)

| Item | Gatilho |
| :-- | :-- |
| Ordenação/paginação no banco (colunas geradas + índices) | >5.000 linhas/org · P95 listagem >500ms · RAM >256MB · heap OOM |
| Índice parcial / coluna dedicada de cota | P95 do COUNT >100ms ou >~50k eventos/mês por org |
| Claim otimista de órfãs + visão de carga por responsável | 10+ operadores |
| Busca ampliada (contato/protocolo/telefone) | 100+ demandas por operador |
| Saved views por operador | power users |
| Particionamento mensal dos logs de webhook | ~1M linhas |
| Avatar fase 2 (persistir no Storage) + backfill | fotos quebradas frequentes (URL de CDN expira) |
| Figurinhas (sticker) no composer | pipeline próprio de conversão |
| Nome de grupo via push (`groups.upsert`) | hoje só sob demanda; retorno se renomeação frequente incomodar |

## 5. Dívidas conscientes (registradas, não bloqueiam)

| Dívida | Natureza / plano |
| :-- | :-- |
| Guard anti-cross-tenant **no destino** do ingest (DT-12) | hoje confia que a instância do payload pertence à org dona do token; hardening = rejeitar payload de instância alheia |
| Relógio/TZ do container do gateway de canal divergente | infra: corrigir NTP/TZ; afeta carimbos do payload |
| Rótulo "Upgrade" em movimento de downgrade | cosmético; derivar da posição relativa dos tiers |
| Confirm de downgrade não cruza uso atual × teto do alvo | produto, não motor |
| Suspensão de login não revoga JWT já emitido | padrão do auth; endurecer com sign-out forçado no ato do ban |
| Heurística de live-mode por NODE_ENV em caminho admin | confirmar contra a resolução usada pelo checkout; trocar 1 linha se houver env dedicada |
| Race teórica na resolução de intent por plano (troca) | compartilha a janela da primeira compra; solução limpa exigiria referência externa injetável que o gateway não oferece |
| Sessão expira em momento indeterminado ("sem acesso", recupera sozinha) | causa nunca investigada |
| Duplicidade aparente de triggers no dicionário; helpers de papel dispersos; definições de role nunca vistas | auditoria de schema/dedupe estético, sem pressa |
| `file_name` guarda extensão original vs caminho com extensão do mapa MIME | cosmético |

---

## Como atualizar este arquivo

1. Mudou estado de qualquer item → edite a linha **aqui**, na mesma sessão.
2. ✅ exige evidência; sem prova de runtime use 🟡 e diga o que falta.
3. ⏸️ sempre com gatilho de retorno; nunca "aberto" sem dono nem "verde" sem prova.
4. Item novo de escala entra em 🔭 com gatilho mensurável, não como dívida.
5. Antes de commitar, rode o guard de segredos do [`README.md`](./README.md).

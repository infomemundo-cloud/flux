# Documentação de engenharia — Flux

Este diretório é a **fonte da verdade escrita** do projeto. Substitui o antigo
`flux_doc.md` (diário de bordo), que misturava estado atual, histórico de testes,
dúvidas resolvidas e valores sensíveis no mesmo texto.

## Os dois documentos

| Arquivo | Responde | Tom |
| :-- | :-- | :-- |
| [`ENGINEERING_HANDBOOK.md`](./ENGINEERING_HANDBOOK.md) | **Como o sistema funciona hoje** e como operá-lo | Declarativo, atemporal |
| [`DECISIONS_LOG.md`](./DECISIONS_LOG.md) | **Por que foi feito assim** (e o que não desfazer) | ADRs curtos: contexto → opções → decisão → guard |

O Handbook descreve o presente. O Decisions Log guarda as cicatrizes que impedem
regressão. Logs de terminal, queries de diagnóstico, tentativas numeradas e
dúvidas já respondidas **não pertencem a nenhum dos dois**.

## Ordem de leitura sugerida

1. Handbook §0–§2 — o que é o produto, stack, topologia de canal.
2. Handbook §4 — diretrizes permanentes (cache, layout, RBAC, auditoria).
3. Handbook do módulo que você vai tocar (§5 ingest, §6 fila, §8 billing…).
4. `DECISIONS_LOG.md` — leia o ADR correspondente **antes** de "simplificar" algo.
5. Handbook §13–§14 — runbook e estado de validação.

## Regra anti-drift

- Código no disco + comportamento observado em produção **vencem** este texto.
  Achou divergência? Corrija o documento na mesma sessão.
- Mapa de arquivos e responsabilidades vive em `flux.md` (árvore anotada). Este
  diretório **não replica a árvore**.
- Schema: a fonte é o banco remoto + dicionário gerado. `supabase/` está fora do
  repo por política; migrations são aplicadas via CLI a partir do workspace local.

## Política de conteúdo (o que pode subir)

Versionado aqui: arquitetura, fluxos, contratos, decisões, runbook — **sempre com
placeholders** (`<org_id>`, `wht_<token>`, `<APP_USR-...>`, `<project-ref>`,
`<ip-da-vps>`).

**Nunca** neste diretório: tokens/secrets reais, app IDs e collector IDs do
gateway, project-ref, IPs, telefones/JIDs, e-mails e nomes de testers/clientes,
autópsia de incidente com dados reais. Isso vive em `doc/private/` (ignorado pelo
git): `INCIDENTS.md`, `CREDENTIALS_MAP.md`, `TESTERS.md`.

### Rede de segurança antes de commitar

```bash
rg -n 'wht_[a-f0-9]{20,}|APP_USR-[0-9]|TEST-[0-9]|api[k]ey|[0-9]{12,}@s\.whatsapp\.net' doc/ --glob '!private/**'
# esperado: VAZIO
# api[k]ey com classe de caractere é proposital: evita que o próprio comando
# documentado seja detectado pelo scan (self-match), sem perder detecção real.
```

Acrescente ao padrão os identificadores de infra do seu ambiente (IP da VPS,
project-ref) — eles não estão escritos aqui de propósito.

## Convenção de status usada no Handbook

| Marca | Significado |
| :-- | :-- |
| ✅ | Implementado **e** com evidência (log/SQL/observação) |
| 🟡 | Código completo e tipado; falta validação de runtime |
| ⏸️ | Diferido por decisão de produto, com gatilho de retorno registrado |
| 🔭 | Evolução por gatilho de escala — não é dívida, é plano |

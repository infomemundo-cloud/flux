import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { StateEnum, PriorityEnum, OP_ROLES, assertMember } from "@/lib/demandas/demandas-guard";
import { resolveAccountAccess } from "@/lib/billing/account-access";

/**
 * Shape da citação ("em resposta a…") gravada no metadata dos eventos.
 * É um snapshot da mensagem citada (autor + texto + tipo) — não um FK
 * rígida: se o evento original for excluído, a citação continua legível.
 */
const QuotedSchema = z.object({
  event_id: z.string().uuid().optional(),
  author: z.string().max(120),
  content: z.string().max(4000),
  kind: z.string().max(40),
});

export const listDemandas = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        orgId: z.string().uuid(),
        state: StateEnum.optional(),
        assignedToMe: z.boolean().optional(),
        assigneeId: z.string().uuid().nullable().optional(),
        // Escopo das abas da Fila (padrão Intercom): all = visão do papel,
        // mine = só minhas, orphan = só sem responsável. Operador no "all"
        // é forçado server-side pra mine+orphan (regra de produto, sem bypass).
        scope: z.enum(["all", "mine", "orphan"]).optional(),
        search: z.string().optional(),
        // Aba "Atrasadas": filtra só demandas com SLA estourado ANTES de
        // ordenar/paginar. A aba "Fila" lista tudo em ordem de atividade
        // (atrasadas inline, com a borda carmim delas).
        overdueOnly: z.boolean().optional(),
        // Paginação: offset/limit com defaults seguros. limit tem teto de 100
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(100).default(20),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const role = await assertMember(context.supabase, data.orgId, context.userId);
    // Escopo efetivo: operador na aba Fila (all) vê só SUAS + ÓRFÃS.
    const effectiveScope =
      role === "operador" && (data.scope ?? "all") === "all"
        ? "mine_or_orphan"
        : (data.scope ?? "all");
    // "Agora" único: alimenta o filtro SQL de overdue (aba Atrasadas) E o
    // badge overdueCount — mesma âncora temporal nos dois, sem drift de ms.
    const nowIso = new Date().toISOString();
    // 1. Builder com TODOS os filtros + ordenação + paginação no banco.
    //    O { count: "exact" } devolve o total do conjunto filtrado no header
    //    Content-Range (1 request, não N) — é o `total` da paginação da aba.
    let q = context.supabase
      .from("demandas")
      .select(
        "id, protocol, title, state, priority, due_at, assignee_id, contact_id, whatsapp_jid, created_at, updated_at, last_message_preview, last_message_at, contacts:contact_id(name, phone, avatar_url), channels:channel_id(kind, name)",
        { count: "exact" },
      )
      .eq("org_id", data.orgId);
    if (data.state) q = q.eq("state", data.state);
    if (data.assignedToMe) q = q.eq("assignee_id", context.userId);
    if (data.assigneeId === null) q = q.is("assignee_id", null);
    else if (typeof data.assigneeId === "string") q = q.eq("assignee_id", data.assigneeId);
    if (effectiveScope === "mine") q = q.eq("assignee_id", context.userId);
    else if (effectiveScope === "orphan") q = q.is("assignee_id", null);
    else if (effectiveScope === "mine_or_orphan")
      q = q.or(`assignee_id.eq.${context.userId},assignee_id.is.null`);
    if (data.search) q = q.ilike("title", `%${data.search}%`);
    // Overdue no banco (era rows.filter(isOverdue) em memória). Predicado
    // idêntico ao isOverdue antigo e ao badge overdueCount: due_at vencido
    // ∧ state ≠ concluido (revisão-humana vencida entra, como antes).
    if (data.overdueOnly) {
      q = q.lt("due_at", nowIso).neq("state", "concluido");
    }
    // Ordenação + paginação no banco (era working.sort(activityOf) +
    // working.slice). PARIDADE EXATA com o activityOf em JS: vale o invariante
    // updated_at ≥ last_message_at sempre — o RPC ingest_upsert_demand iguala
    // os dois na mensagem (updated_at = p_message_at) e update de estado só
    // AVANÇA updated_at; nunca há caminho que suba last_message_at sem subir
    // updated_at junto. Logo max(lm, up) ≡ up, e ORDER BY updated_at DESC é o
    // mesmo sort. O tiebreak por id dá ordem total determinística (necessário
    // pro .range() não pular/duplicar linhas em empates de updated_at; a query
    // original não tinha ORDER BY, então empates já eram ordem de heap).
    q = q
      .order("updated_at", { ascending: false })
      .order("id", { ascending: false })
      .range(data.offset, data.offset + data.limit - 1);
    const { data: rows, count, error } = await q;
    if (error) throw new Error(error.message);
    // 2. Contagens das 4 abas via head counts (independentes da paginação e
    //    do escopo atual): os badges nunca mentem ao trocar de aba.
    const baseCount = () => {
      let c = context.supabase
        .from("demandas")
        .select("id", { count: "exact", head: true })
        .eq("org_id", data.orgId);
      if (data.state) c = c.eq("state", data.state);
      if (data.search) c = c.ilike("title", `%${data.search}%`);
      return c;
    };
    // Tipado pelo retorno de baseCount: preserva a cadeia do builder e o
    // contexto de tipo dos .then() (sem isso, noImplicitAny acusa TS7006).
    const withRoleScope = (c: ReturnType<typeof baseCount>) =>
      role === "operador"
        ? c.or(`assignee_id.eq.${context.userId},assignee_id.is.null`)
        : c;
    const [filaCount, mineCount, orphanCount, overdueCount] = await Promise.all([
      withRoleScope(baseCount()).then((r) => r.count ?? 0),
      baseCount().eq("assignee_id", context.userId).then((r) => r.count ?? 0),
      baseCount().is("assignee_id", null).then((r) => r.count ?? 0),
      withRoleScope(baseCount())
        .lt("due_at", nowIso)
        .neq("state", "concluido")
        .then((r) => r.count ?? 0),
    ]);
    const counts = {
      fila: filaCount,
      mine: mineCount,
      orphan: orphanCount,
      overdue: overdueCount,
    };
    // 3. rows JÁ É o lote da aba, na ordem de atividade, pós-range no banco.
    //    Os passos de não-lidas (4) e assignees (5) operam sobre ele como antes.
    const paginatedRows = rows ?? [];
    const ids = paginatedRows.map((r: any) => r.id as string);
    // 4. NÃO LIDAS POR USUÁRIO: última message_in da demanda vs viewed_at
    //    deste membro em demanda_views. Sem view = nunca aberta = não lida.
    //    Service role porque demanda_views tem RLS default-deny (policies só
    //    pra uso futuro via client; hoje tudo passa por aqui).
    if (ids.length > 0) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: evs } = await supabaseAdmin
        .from("demanda_events")
        .select("demanda_id, created_at")
        .eq("kind", "message_in")
        .in("demanda_id", ids)
        .order("created_at", { ascending: false });
      const lastInbound = new Map<string, string>();
      for (const e of evs ?? []) {
        if (!lastInbound.has(e.demanda_id)) lastInbound.set(e.demanda_id, e.created_at);
      }
      const { data: views } = await supabaseAdmin
        .from("demanda_views")
        .select("demanda_id, viewed_at")
        .eq("user_id", context.userId)
        .in("demanda_id", ids);
      const viewed = new Map<string, string>(
        (views ?? []).map((v: any) => [v.demanda_id, v.viewed_at]),
      );
      for (const r of paginatedRows as any[]) {
        const li = lastInbound.get(r.id);
        const vw = viewed.get(r.id);
        r.unread = !!li && (!vw || li > vw);
      }
    }
    // 5. Resolve nomes dos responsáveis em batch (apenas dos itens paginados)
    const assignees: Record<string, { id: string; name: string }> = {};
    const assigneeIds = [
      ...new Set((paginatedRows ?? []).map((r: any) => r.assignee_id).filter(Boolean) as string[]),
    ];
    if (assigneeIds.length > 0) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await Promise.all(
        assigneeIds.map(async (uid) => {
          const { data: u } = await supabaseAdmin.auth.admin.getUserById(uid);
          const meta = (u.user?.user_metadata ?? {}) as Record<string, unknown>;
          const email = u.user?.email ?? null;
          const name =
            (typeof meta.full_name === "string" && meta.full_name) ||
            (typeof meta.name === "string" && meta.name) ||
            (email ? email.split("@")[0] : `Usuário ${uid.slice(0, 6)}`);
          assignees[uid] = { id: uid, name: name as string };
        }),
      );
    }
    return {
      rows: paginatedRows,
      assignees,
      // total = tamanho da ABA atual (paginação), agora do count do banco
      // (era working.length em memória); counts = badges das 4 abas (fila/
      // mine/orphan/overdue), sempre do escopo completo filtrado.
      total: count ?? 0,
      counts,
      offset: data.offset,
      limit: data.limit,
    };
  });

/**
 * Marca TODAS as demandas da org como lidas pra este membro (upsert em
 * demanda_views). É a ação secundária do menu "..." da fila — limpa os dots
 * de não-lida de uma vez sem precisar abrir demanda por demanda.
 */
export const markAllDemandasRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ orgId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertMember(context.supabase, data.orgId, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: ids, error } = await supabaseAdmin
      .from("demandas")
      .select("id")
      .eq("org_id", data.orgId);
    if (error) throw new Error(error.message);
    const now = new Date().toISOString();
    const payload = (ids ?? []).map((r: any) => ({
      demanda_id: r.id as string,
      user_id: context.userId,
      viewed_at: now,
    }));
    if (payload.length > 0) {
      const { error: upErr } = await supabaseAdmin
        .from("demanda_views")
        .upsert(payload, { onConflict: "demanda_id,user_id" });
      if (upErr) throw new Error(upErr.message);
    }
    return { ok: true, count: payload.length };
  });

/**
 * Janela INICIAL de mensagens na abertura da demanda.
 * 20 mensagens = ~1-2 telas de conversa — padrão Telegram/Slack mobile.
 * Conversas com menos de 20 eventos retornam tudo (olderCursor = null).
 * Valor menor que 50 (anterior) torna o efeito de paginação visível em
 * conversas curtas-médias (30+ eventos já mostram "Carregar anteriores").
 */
const INITIAL_EVENTS_PAGE_SIZE = 20;

/**
 * Tamanho do lote de scroll (quando usuário sobe a tela).
 * 30 = padrão Intercom/Zendesk — carrega mais que a janela inicial
 * pra reduzir o número de scrolls até o início da conversa.
 */
const OLDER_EVENTS_PAGE_SIZE = 30;

/**
 * Chave cronológica de um evento: hora de ENVIO declarada pelo remetente
 * (metadata.message_ts, capturada no ingest a partir do payload do canal —
 * imune a races de commit entre webhooks paralelos), com fallback para
 * created_at em eventos sem ela (sistema, comentários, legados).
 * Strings ISO comparam lexicograficamente = cronologicamente.
 */
function eventChronoKey(e: any): string {
  const ts = typeof e.metadata?.message_ts === "string" ? e.metadata.message_ts : "";
  return ts || (e.created_at as string);
}

/**
 * Ordena um lote de eventos pela cronologia da CONVERSA (asc).
 * Tiebreak por created_at dá ordem total determinística pra empates
 * de message_ts (granularidade de segundo do payload do canal).
 */
function sortChronological(events: any[]): any[] {
  return [...events].sort((a, b) => {
    const ka = eventChronoKey(a);
    const kb = eventChronoKey(b);
    if (ka !== kb) return ka < kb ? -1 : 1;
    const ca = a.created_at as string;
    const cb = b.created_at as string;
    return ca < cb ? -1 : ca > cb ? 1 : 0;
  });
}

/**
 * Assina URLs de mídia pra uma lista de eventos (paralelo, tolerante a
 * falhas — evento com falha de assinatura volta com media_url_signed=null
 * e o bubble mostra "mídia indisponível").
 */
async function signEventsMedia(events: any[]): Promise<any[]> {
  const { signedMediaUrl } = await import("@/lib/demandas/media-storage");
  return Promise.all(
    (events ?? []).map(async (e: any) => {
      if (!e.media_url) return e;
      const [url, thumb] = await Promise.all([
        signedMediaUrl(e.media_url, 3600),
        e.metadata?.media_thumb ? signedMediaUrl(e.metadata.media_thumb, 3600) : Promise.resolve(null),
      ]);
      return { ...e, media_url_signed: url, media_thumb_signed: thumb };
    }),
  );
}

/**
 * Resolve atores (nome + email + role) pra um conjunto de user_ids
 * encontrados em eventos/demanda. Batch único (membership + getUserById)
 * pra evitar N+1.
 */
async function resolveActors(
  supabaseUser: any,
  orgId: string,
  ids: Set<string>,
): Promise<Record<string, { id: string; name: string; email: string | null; role: string | null }>> {
  const actors: Record<string, { id: string; name: string; email: string | null; role: string | null }> = {};
  if (!ids.size) return actors;
  const idList = [...ids];
  const { data: mems } = await supabaseUser
    .from("memberships")
    .select("user_id, role")
    .eq("org_id", orgId)
    .in("user_id", idList);
  const roleById = new Map((mems ?? []).map((m: any) => [m.user_id, m.role as string]));
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  await Promise.all(
    idList.map(async (uid) => {
      const { data: u } = await supabaseAdmin.auth.admin.getUserById(uid);
      const meta = (u.user?.user_metadata ?? {}) as Record<string, unknown>;
      const email = u.user?.email ?? null;
      const name =
        (typeof meta.full_name === "string" && meta.full_name) ||
        (typeof meta.name === "string" && meta.name) ||
        (email ? email.split("@")[0] : `Usuário ${uid.slice(0, 6)}`);
      actors[uid] = { id: uid, name: name as string, email, role: (roleById.get(uid) as string | undefined) ?? null };
    }),
  );
  return actors;
}

/**
 * Detalhe da demanda com HISTÓRICO PAGINADO (padrão WhatsApp Web).
 * Retorna só as últimas INITIAL_EVENTS_PAGE_SIZE mensagens (ordenadas
 * cronológicas) + olderCursor (created_at do mais antigo, null se não tem
 * mais). Cliente busca lotes anteriores via listOlderEvents.
 * Benefícios (ciclo de corte de egress/logs):
 *   - Conversa antiga (1000 eventos, 300 mídias) → 10x menos payload +
 *     95% menos signedMediaUrl() a cada refetch
 *   - Abertura de demanda cai de 800-2000ms pra 100-200ms
 *   - Memoria do browser cai proporcionalmente (20 bolhas no DOM, não 1000)
 */
export const getDemanda = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: dem, error } = await context.supabase
      .from("demandas")
      .select(
        "*, contacts:contact_id(id, name, phone, email, avatar_url, notes, tags, company), channels:channel_id(id, kind, name)",
      )
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!dem) throw new Error("Demanda não encontrada");
    // Marca como vista pra este usuário — o dot de "não lida" some na fila.
    // Upsert idempotente (PK demanda_id+user_id); falha aqui NÃO pode
    // derrubar a abertura da demanda, então engolimos com log.
    try {
      const { supabaseAdmin: adminViews } = await import("@/integrations/supabase/client.server");
      await adminViews
        .from("demanda_views")
        .upsert(
          { demanda_id: data.id, user_id: context.userId, viewed_at: new Date().toISOString() },
          { onConflict: "demanda_id,user_id" },
        );
    } catch (e) {
      console.error("[getDemanda] falha ao marcar vista", e);
    }
    // PAGINAÇÃO: busca os últimos INITIAL_EVENTS_PAGE_SIZE+1 eventos (o +1
    // serve pra saber se tem mais antigos sem COUNT adicional). Ordem DESC
    // pra pegar os mais recentes primeiro, depois revertemos pra cronológica.
    const { data: eventsRaw } = await context.supabase
      .from("demanda_events")
      .select("*")
      .eq("demanda_id", data.id)
      .order("created_at", { ascending: false })
      .limit(INITIAL_EVENTS_PAGE_SIZE + 1);
    const hasMore = (eventsRaw ?? []).length > INITIAL_EVENTS_PAGE_SIZE;
    const page = (eventsRaw ?? []).slice(0, INITIAL_EVENTS_PAGE_SIZE);
    // Ordem cronológica pela hora de ENVIO (metadata.message_ts) — imune a
    // races de commit entre webhooks paralelos. Legado/sistema caem no
    // fallback created_at. Cursor/paginação seguem por created_at (estável).
    const window = sortChronological(page);
    // Cursor = MENOR created_at do lote (último do fetch DESC): garante que
    // a próxima página (lt cursor) não repita nada desta janela mesmo quando
    // a cronologia diverge da ordem de insert.
    const olderCursor: string | null =
      hasMore && page.length > 0 ? (page[page.length - 1].created_at as string) : null;
    const signedEvents = await signEventsMedia(window);
    // Identidade dos personagens: quem criou, mudou status, comentou e é responsável.
    const ids = new Set<string>();
    if (dem.created_by) ids.add(dem.created_by as string);
    if (dem.assignee_id) ids.add(dem.assignee_id as string);
    for (const e of signedEvents ?? []) {
      if (e.actor_id) ids.add(e.actor_id as string);
      if (e.kind === "assigned") {
        if (e.from_value) ids.add(e.from_value as string);
        if (e.to_value) ids.add(e.to_value as string);
      }
    }
    const actors = await resolveActors(context.supabase, dem.org_id, ids);
    // "Demanda nº X deste contato" + anteriores (aba Demanda do trilho).
    // Três queries baratas (2 head counts + lista limitada) só quando existe
    // contato vinculado; sem contato, contactStats = null e o trilho omite.
    let contactStats: {
      posicao: number;
      total: number;
      anteriores: { id: string; protocol: string | null; state: string; created_at: string }[];
    } | null = null;
    if (dem.contact_id) {
      const { count: total, error: totErr } = await context.supabase
        .from("demandas")
        .select("id", { count: "exact", head: true })
        .eq("contact_id", dem.contact_id);
      if (totErr) throw new Error(totErr.message);
      const { count: before, error: befErr } = await context.supabase
        .from("demandas")
        .select("id", { count: "exact", head: true })
        .eq("contact_id", dem.contact_id)
        .lt("created_at", dem.created_at);
      if (befErr) throw new Error(befErr.message);
      const { data: anteriores, error: antErr } = await context.supabase
        .from("demandas")
        .select("id, protocol, state, created_at")
        .eq("contact_id", dem.contact_id)
        .lt("created_at", dem.created_at)
        .order("created_at", { ascending: false })
        .limit(4);
      if (antErr) throw new Error(antErr.message);
      contactStats = {
        posicao: (before ?? 0) + 1,
        total: total ?? 1,
        anteriores: (anteriores ?? []) as {
          id: string;
          protocol: string | null;
          state: string;
          created_at: string;
        }[],
      };
    }
    return {
      demanda: dem,
      events: signedEvents,
      olderCursor,
      actors,
      viewerId: context.userId,
      contactStats,
    };
  });

/**
 * Busca lote ANTERIOR de eventos (scroll pra cima no histórico).
 * Chamado pelo cliente quando o sentinel no topo do DemandaHistory entra
 * na viewport. Retorna os próximos OLDER_EVENTS_PAGE_SIZE eventos antes do
 * cursor, ordenados cronologicamente, + novo olderCursor (null se acabou).
 * Assina URLs de mídia SÓ do lote novo (dedup por event_id no cliente).
 */
export const listOlderEvents = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        demandaId: z.string().uuid(),
        before: z.string().datetime({ offset: true }), // cursor: created_at do mais antigo já carregado (PostgREST retorna timestamptz com offset +00:00, não Z)
        limit: z.number().int().min(10).max(100).default(OLDER_EVENTS_PAGE_SIZE),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // 1. Verifica acesso à demanda (membership via org_id)
    const { data: dem, error: demErr } = await context.supabase
      .from("demandas")
      .select("org_id")
      .eq("id", data.demandaId)
      .maybeSingle();
    if (demErr) throw new Error(demErr.message);
    if (!dem) throw new Error("Demanda não encontrada");
    await assertMember(context.supabase, dem.org_id, context.userId);
    // 2. Busca lote anterior (DESC +1 pra detectar "tem mais")
    const { data: eventsRaw } = await context.supabase
      .from("demanda_events")
      .select("*")
      .eq("demanda_id", data.demandaId)
      .lt("created_at", data.before)
      .order("created_at", { ascending: false })
      .limit(data.limit + 1);
    const hasMore = (eventsRaw ?? []).length > data.limit;
    const page = (eventsRaw ?? []).slice(0, data.limit);
    const window = sortChronological(page);
    const olderCursor: string | null =
      hasMore && page.length > 0 ? (page[page.length - 1].created_at as string) : null;
    // 3. Assina URLs de mídia SÓ do lote novo
    const signed = await signEventsMedia(window);
    // 4. Atores do lote (batch único)
    const ids = new Set<string>();
    for (const e of signed) {
      if (e.actor_id) ids.add(e.actor_id as string);
      if (e.kind === "assigned") {
        if (e.from_value) ids.add(e.from_value as string);
        if (e.to_value) ids.add(e.to_value as string);
      }
    }
    const actors = await resolveActors(context.supabase, dem.org_id, ids);
    return { events: signed, olderCursor, actors };
  });

export const createDemanda = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        orgId: z.string().uuid(),
        title: z
          .string({ required_error: "Informe um título para a demanda." })
          .trim()
          .min(3, { message: "O título precisa ter pelo menos 3 caracteres." })
          .max(200, { message: "O título pode ter no máximo 200 caracteres." }),
        description: z
          .string()
          .max(5000, { message: "A descrição pode ter no máximo 5000 caracteres." })
          .optional(),
        priority: PriorityEnum.default("media"),
        due_at: z.string().datetime().optional(),
        contact_name: z
          .string()
          .max(120, { message: "O nome do contato pode ter no máximo 120 caracteres." })
          .optional(),
        contact_phone: z
          .string()
          .max(40, { message: "O telefone pode ter no máximo 40 caracteres." })
          .optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const role = await assertMember(context.supabase, data.orgId, context.userId);
    if (!OP_ROLES.includes(role as (typeof OP_ROLES)[number]))
      throw new Error("Sem permissão para criar");

    // ◆ FASE 3 — GATE DE CRIAÇÃO (Opção A / D2-D3) ◆ grace/suspended barram
    // demanda NOVA (manual). Responder demanda existente segue liberado no
    // grace; message_in novo é barrado no ingest; saída, no send (blocked).
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const access = await resolveAccountAccess(supabaseAdmin, data.orgId);
    if (access.access_level === "readonly")
      throw new Error(
        "Sua conta está em período de carência. Você pode responder às demandas existentes, mas não é possível criar novas demandas até a renovação do plano.",
      );
    if (access.access_level === "blocked")
      throw new Error(
        "Sua conta foi suspensa por inadimplência. Regularize o pagamento para liberar a criação de demandas. O histórico continua disponível para consulta.",
      );

    let contactId: string | null = null;
    if (data.contact_name || data.contact_phone) {
      const { data: c, error: ce } = await supabaseAdmin
        .from("contacts")
        .insert({
          org_id: data.orgId,
          name: data.contact_name ?? null,
          phone: data.contact_phone ?? null,
        })
        .select("id")
        .single();
      if (ce) throw new Error(ce.message);
      contactId = c.id;
    }
    const { data: dem, error } = await supabaseAdmin
      .from("demandas")
      .insert({
        org_id: data.orgId,
        title: data.title,
        description: data.description ?? null,
        priority: data.priority,
        due_at: data.due_at ?? null,
        contact_id: contactId,
        created_by: context.userId,
      })
      .select("id, protocol")
      .single();
    if (error) throw new Error(error.message);
    return dem;
  });

export const updateDemanda = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        state: StateEnum.optional(),
        priority: PriorityEnum.optional(),
        assignee_id: z.string().uuid().nullable().optional(),
        due_at: z.string().datetime().nullable().optional(),
        title: z
          .string()
          .trim()
          .min(3, { message: "O título precisa ter pelo menos 3 caracteres." })
          .max(200, { message: "O título pode ter no máximo 200 caracteres." })
          .optional(),
        description: z
          .string()
          .max(5000, { message: "A descrição pode ter no máximo 5000 caracteres." })
          .nullable()
          .optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { id, ...rest } = data;
    const { data: currentDem, error: curErr } = await context.supabase
      .from("demandas")
      .select("org_id")
      .eq("id", id)
      .maybeSingle();
    if (curErr) throw new Error(curErr.message);
    if (!currentDem) throw new Error("Demanda não encontrada");
    const role = await assertMember(context.supabase, currentDem.org_id, context.userId);
    if (!OP_ROLES.includes(role as (typeof OP_ROLES)[number]))
      throw new Error("Sem permissão para editar");
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) patch[k] = v;
    // Ninguém preenchia resolved_at em lugar nenhum do sistema — o contador
    // "Concluídas" contava certo (bate em state), mas o gráfico "Últimos 14
    // dias" e o KPI de tendência dependem desse campo, que ficava sempre
    // null. Preenche ao concluir, limpa se for reaberta depois.
    if ("state" in patch) {
      patch.resolved_at = patch.state === "concluido" ? new Date().toISOString() : null;
    }
    // Usa context.supabase (cliente autenticado) em vez de supabaseAdmin para que o trigger
    // log_demanda_changes consiga resolver auth.uid() e gravar actor_id corretamente.
    const { data: dem, error } = await context.supabase
      .from("demandas")
      .update(patch as never)
      .eq("id", id)
      .select("id, state")
      .single();
    if (error) throw new Error(error.message);
    return dem;
  });

export const addComment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        demandaId: z.string().uuid(),
        orgId: z.string().uuid(),
        content: z
          .string()
          .trim()
          .min(1, { message: "Escreva um comentário antes de enviar." })
          .max(4000, { message: "O comentário pode ter no máximo 4000 caracteres." }),
        // Citação opcional ("em resposta a…") — snapshot da mensagem citada
        // gravado no metadata do evento de comentário.
        quoted: QuotedSchema.optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // metadata só entra quando há citação: a coluna tem default próprio e é
    // NOT NULL — inserir null explícito era o erro do comentário interno sem
    // reply. Sem citação, omitimos a chave e o default do banco vale.
    const { error } = await supabaseAdmin.from("demanda_events").insert({
      org_id: data.orgId,
      demanda_id: data.demandaId,
      kind: "commented",
      actor_id: context.userId,
      content: data.content,
      ...(data.quoted ? { metadata: { quoted: data.quoted } } : {}),
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const deleteDemanda = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: dem, error: fetchErr } = await context.supabase
      .from("demandas")
      .select("org_id")
      .eq("id", data.id)
      .maybeSingle();
    if (fetchErr) throw new Error(fetchErr.message);
    if (!dem) throw new Error("Demanda não encontrada");
    const role = await assertMember(context.supabase, dem.org_id, context.userId);
    if (!["owner", "admin"].includes(role))
      throw new Error("Apenas owners e admins podem excluir demandas.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("demandas").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/**
 * Resolve ator (nome + email + role) de um único evento via Realtime.
 * Chamado pelo cliente quando um evento novo chega e o ator não está
 * no cache local de atores (evita re-resolver todos os atores do histórico).
 */
export const resolveEventActor = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        orgId: z.string().uuid(),
        userId: z.string().uuid(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertMember(context.supabase, data.orgId, context.userId);
    const { data: mem } = await context.supabase
      .from("memberships")
      .select("role")
      .eq("org_id", data.orgId)
      .eq("user_id", data.userId)
      .maybeSingle();
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: u } = await supabaseAdmin.auth.admin.getUserById(data.userId);
    const meta = (u.user?.user_metadata ?? {}) as Record<string, unknown>;
    const email = u.user?.email ?? null;
    const name =
      (typeof meta.full_name === "string" && meta.full_name) ||
      (typeof meta.name === "string" && meta.name) ||
      (email ? email.split("@")[0] : `Usuário ${data.userId.slice(0, 6)}`);
    return {
      id: data.userId,
      name: name as string,
      email,
      role: mem?.role ?? null,
    };
  });

/**
 * Assina URL de mídia de um evento específico (chamado pelo Realtime
 * quando um evento novo chega com mídia, pra não depender de refetch).
 */
export const signEventMedia = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        mediaUrl: z.string(),
        thumbUrl: z.string().nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const { signedMediaUrl } = await import("@/lib/demandas/media-storage");
    const [url, thumb] = await Promise.all([
      signedMediaUrl(data.mediaUrl, 3600),
      data.thumbUrl ? signedMediaUrl(data.thumbUrl, 3600) : Promise.resolve(null),
    ]);
    return { url, thumb };
  });

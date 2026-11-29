import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCheck,
  ChevronRight,
  Filter,
  MoreHorizontal,
  Plus,
  Search,
  X,
} from "lucide-react";
import { InfoTip } from "@/components/info-tip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** Abas da fila: escopo (Fila/Minhas/Órfãs) + corte de SLA (Atrasadas). */
export type FilaTab = "fila" | "minhas" | "orfas" | "atrasadas";

/** Contagens das 4 abas (head counts do servidor, independentes da paginação). */
export type FilaCounts = { fila: number; mine: number; orphan: number; overdue: number };

/** Opções do filtro de estado (mesma ordem e rótulos do menu anterior). */
const STATES = [
  { v: undefined, label: "Todas" },
  { v: "novo", label: "Novo" },
  { v: "em_analise", label: "Em análise" },
  { v: "aguardando_cliente", label: "Aguardando cliente" },
  { v: "aguardando_revisao_humana", label: "Aguardando revisão" },
  { v: "concluido", label: "Concluído" },
] as const;

/** Cor do dot de estado no gatilho do filtro (mesmos tokens da borda do card). */
function stateDotColor(v: string | undefined): string {
  switch (v) {
    case "novo":
      return "bg-[var(--state-novo)]";
    case "em_analise":
      return "bg-[var(--state-analise)]";
    case "aguardando_cliente":
      return "bg-[var(--state-aguardando)]";
    case "aguardando_revisao_humana":
      return "bg-[var(--pill-violet-fg)]";
    case "concluido":
      return "bg-[var(--state-resolvido)]";
    default:
      return "bg-muted-foreground/30";
  }
}

/**
 * Estilo das pílulas de aba — MESMO idioma visual das Configurações
 * (TAB_TRIGGER_CLASS de configuracoes/route.tsx), adaptado pra strip
 * compacta da fila: reset do shadcn + pílula flutuante, rolagem livre,
 * feedback tátil active:scale-95. Texto explícito:
 * Fila · Minhas · Órfãs · Atrasadas — sem ícones, com badge de contagem.
 */
const TAB_TRIGGER_CLASS =
  "group shrink-0 inline-flex items-center gap-1 justify-center whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer select-none outline-none transition-all duration-200 ease-in-out active:scale-95" +
  " bg-secondary/50 text-muted-foreground border border-border/50" +
  " hover:bg-secondary hover:text-foreground hover:shadow-sm hover:border-border" +
  " data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-md data-[state=active]:border-primary/20 data-[state=active]:font-semibold";

/**
 * Barra de ferramentas do topo da fila — componente 100% controlado.
 * Faixa única horizontal rolável no mobile e no desktop (via arrasto com mouse
 * ou roda do mouse), parando exatamente onde o usuário solta, com affordance
 * explícita de que há mais itens à direita e respiro final para o botão "+".
 */
export function FilaHeaderToolbar({
  tab,
  onTabChange,
  counts,
  search,
  onSearchChange,
  state,
  onStateChange,
  canMarkAll,
  markingAll,
  onMarkAllRead,
  onNewDemanda,
}: {
  tab: FilaTab;
  onTabChange: (t: FilaTab) => void;
  counts: FilaCounts;
  search: string;
  onSearchChange: (v: string) => void;
  state: string | undefined;
  onStateChange: (v: string | undefined) => void;
  canMarkAll: boolean;
  markingAll: boolean;
  onMarkAllRead: () => void;
  onNewDemanda: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [hasMoreRight, setHasMoreRight] = useState(false);

  const updateScrollAffordance = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const remaining = el.scrollWidth - el.clientWidth - el.scrollLeft;
    setHasMoreRight(remaining > 6);
  }, []);

  useEffect(() => {
    updateScrollAffordance();
    window.addEventListener("resize", updateScrollAffordance);
    return () => window.removeEventListener("resize", updateScrollAffordance);
  }, [updateScrollAffordance, counts]);

  const scrollRightHint = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ left: 140, behavior: "smooth" });
  };

  return (
    <div className="relative">
      {/* Indicador visual à direita quando há mais abas/ações para deslizar */}
      {hasMoreRight && (
        <div
          aria-hidden
          className="pointer-events-none absolute right-0 top-0 bottom-1 w-14 z-10 flex items-center justify-end pr-1 bg-gradient-to-l from-background via-background/85 to-transparent"
        >
          <button
            type="button"
            tabIndex={-1}
            onClick={scrollRightHint}
            aria-label="Deslizar para ver mais ações"
            className="pointer-events-auto grid place-items-center h-6 w-6 rounded-full bg-card/90 border border-border/70 text-muted-foreground shadow-sm hover:text-foreground transition"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* ── FAIXA ÚNICA ROLÁVEL ───────────────────────────────────────
          Tudo aqui dentro rola junto. `flex-nowrap` impede quebra de linha.
          `overflow-x-auto` habilita o scroll horizontal nativo no mobile
          e via mouse/wheel no desktop, sem snap forçado.
      */}
      <div
        ref={scrollRef}
        onScroll={updateScrollAffordance}
        onWheel={(e) => {
          if (e.deltaY !== 0 && e.deltaX === 0 && !e.shiftKey) {
            const el = e.currentTarget;
            if (el.scrollWidth > el.clientWidth) {
              el.scrollLeft += e.deltaY;
            }
          }
        }}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          const target = e.target as HTMLElement;
          if (
            target.closest(
              "button, input, a, [role='menuitem'], [data-radix-popper-content-wrapper]",
            )
          ) {
            return;
          }
          const el = e.currentTarget;
          const startX = e.pageX - el.offsetLeft;
          const scrollStart = el.scrollLeft;
          let moved = false;

          const onMove = (moveEvent: MouseEvent) => {
            const x = moveEvent.pageX - el.offsetLeft;
            const walk = x - startX;
            if (Math.abs(walk) > 4) {
              moved = true;
              el.style.cursor = "grabbing";
              el.style.userSelect = "none";
            }
            if (moved) {
              el.scrollLeft = scrollStart - walk;
            }
          };

          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            el.style.cursor = "";
            el.style.userSelect = "";
          };

          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        }}
        className="flex flex-nowrap items-center gap-1.5 overflow-x-auto scrollbar-none pr-12 pb-1 cursor-grab active:cursor-grabbing"
      >
        {/* ── 1. ABAS (Tabs do shadcn, controladas) ─────────────────── */}
        <Tabs
          value={tab}
          onValueChange={(v) => onTabChange(v as FilaTab)}
          className="shrink-0"
        >
          <TabsList className="flex flex-nowrap items-center gap-1.5 w-max h-auto bg-transparent p-0 justify-start rounded-none">
            <TabsTrigger value="fila" className={TAB_TRIGGER_CLASS}>
              Fila
              <span className="rounded-full bg-primary/15 text-primary group-data-[state=active]:bg-background group-data-[state=active]:text-foreground px-1.5 py-px text-[10px] font-bold tabular-nums transition-colors">
                {counts.fila}
              </span>
            </TabsTrigger>

            {counts.mine > 0 && (
              <TabsTrigger value="minhas" className={TAB_TRIGGER_CLASS}>
                Minhas
                <span className="rounded-full bg-secondary px-1.5 py-px text-[10px] font-bold tabular-nums text-foreground">
                  {counts.mine}
                </span>
              </TabsTrigger>
            )}

            {counts.orphan > 0 && (
              <TabsTrigger value="orfas" className={TAB_TRIGGER_CLASS}>
                Órfãs
                <span className="rounded-full bg-secondary px-1.5 py-px text-[10px] font-bold tabular-nums text-foreground">
                  {counts.orphan}
                </span>
              </TabsTrigger>
            )}

            <TabsTrigger value="atrasadas" className={TAB_TRIGGER_CLASS}>
              Atrasadas
              {counts.overdue > 0 && (
                <span className="rounded-full bg-[var(--pill-red-bg)] px-1.5 py-px text-[10px] font-bold tabular-nums text-[var(--pill-red-fg)]">
                  {counts.overdue}
                </span>
              )}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {/* ── 2. CLUSTER DE AÇÕES (Busca, Filtro, Mais) ─────────────── */}
        <div className="flex shrink-0 items-center gap-0.5 rounded-xl bg-muted/70 p-1">
          {/* Busca */}
          <Popover>
            <PopoverTrigger asChild>
              <button
                title="Buscar"
                aria-label="Buscar"
                className="relative grid place-items-center h-7 w-7 rounded-lg text-muted-foreground transition-all hover:bg-card hover:text-foreground hover:shadow-sm active:scale-[0.92]"
              >
                <Search className="h-3.5 w-3.5" />
                {search && (
                  <span className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-primary" />
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 p-2">
              <div className="relative">
                <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                <input
                  autoFocus
                  value={search}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder="Buscar demanda ou contato..."
                  className="h-9 pl-8 pr-7 rounded-xl border border-border/60 bg-background text-xs w-full outline-none transition focus:border-primary/50 focus:ring-2 focus:ring-primary/15"
                />
                {search && (
                  <button
                    onClick={() => onSearchChange("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </PopoverContent>
          </Popover>

          {/* Filtro de Estado */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                title="Filtrar por status"
                aria-label="Filtrar por status"
                className="relative grid place-items-center h-7 w-7 rounded-lg text-muted-foreground transition-all hover:bg-card hover:text-foreground hover:shadow-sm active:scale-[0.92]"
              >
                <Filter className="h-3.5 w-3.5" />
                {state && (
                  <span
                    className={`absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full ${stateDotColor(state)}`}
                  />
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52 rounded-xl">
              {STATES.map((s) => (
                <DropdownMenuItem
                  key={s.label}
                  onClick={() => onStateChange(s.v)}
                  className={`gap-2 text-xs cursor-pointer rounded-lg ${state === s.v ? "font-semibold text-primary" : ""}`}
                >
                  <span className={`h-2 w-2 rounded-full shrink-0 ${stateDotColor(s.v)}`} />
                  {s.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Mais Opções */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                title="Mais opções"
                aria-label="Mais opções"
                className="grid place-items-center h-7 w-7 rounded-lg text-muted-foreground transition-all hover:bg-card hover:text-foreground hover:shadow-sm active:scale-[0.92]"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56 rounded-xl">
              <DropdownMenuItem
                onClick={onMarkAllRead}
                disabled={markingAll || !canMarkAll}
                className="gap-2 text-xs cursor-pointer rounded-lg"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                {markingAll ? "Marcando..." : "Marcar todas como lidas"}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* ── 3. INFOTIP (viaja junto na faixa) ─────────────────────── */}
        <span className="shrink-0">
          <InfoTip text="Escopos: Fila = turno da equipe (operador vê só suas + órfãs); Minhas = atribuídas a você; Órfãs = sem responsável, disponíveis para assumir; Atrasadas = SLA ou prazo vencido." />
        </span>

        {/* ── 4. AÇÃO PRIMÁRIA (+ Nova Demanda) ─────────────────────── */}
        <button
          onClick={onNewDemanda}
          title="Nova demanda"
          aria-label="Nova demanda"
          className="grid shrink-0 place-items-center h-7 w-7 rounded-lg bg-primary text-primary-foreground shadow-sm transition hover:brightness-110 hover:shadow-md active:scale-[0.96]"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={2.5} />
        </button>

        {/* Respiro final para o botão "+" não parar sob o degradê */}
        <span aria-hidden className="w-3 shrink-0" />
      </div>
    </div>
  );
}

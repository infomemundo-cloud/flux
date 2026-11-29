import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowRight, KeyRound, Users, Webhook } from "lucide-react";
import { listMembers } from "@/lib/orgs.functions";
import { listWebhookTokens } from "@/lib/demandas/webhook-tokens.functions";
import { StatCard } from "@/components/section-ui";
import { OrgIdentitySection } from "./org-identity-section";
import { DangerZoneSection } from "./danger-zone-section";

/**
 * Aba Geral: identidade editável + resumo operacional + Zona de Perigo.
 * A Zona de Perigo é renderizada SOMENTE pra role owner (isOwner vem do
 * route; o guard de owner também existe no servidor).
 */
export function GeralTab({
  orgId,
  orgSlug,
  orgName,
  orgLogoUrl,
  isOwner,
}: {
  orgId: string;
  orgSlug: string;
  orgName: string;
  orgLogoUrl: string | null;
  isOwner: boolean;
}) {
  const membersFn = useServerFn(listMembers);
  const tokensFn = useServerFn(listWebhookTokens);
  const { data: members } = useQuery({
    queryKey: ["members", orgId],
    queryFn: () => membersFn({ data: { orgId } }),
  });
  const { data: tokens } = useQuery({
    queryKey: ["tokens", orgId],
    queryFn: () => tokensFn({ data: { orgId } }),
  });
  return (
    <div className="space-y-6">
      <OrgIdentitySection
        orgId={orgId}
        orgSlug={orgSlug}
        orgName={orgName}
        orgLogoUrl={orgLogoUrl}
      />

      <section aria-label="Resumo da organização" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Resumo da organização
          </h2>
          <Link
            to="/app/o/$slug/equipe"
            params={{ slug: orgSlug }}
            className="inline-flex items-center gap-1 text-xs font-medium text-primary transition hover:underline underline-offset-2"
          >
            Gerenciar equipe
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <StatCard icon={Users} label="Total de membros" value={members?.length ?? "—"} />
          <StatCard icon={KeyRound} label="Tokens ativos" value={tokens?.length ?? "—"} tone="green" />
          <StatCard icon={Webhook} label="Canal de entrada" value="Webhook" tone="violet" />
        </div>
      </section>

      {isOwner && (
        <DangerZoneSection orgId={orgId} orgName={orgName} orgSlug={orgSlug} />
      )}
    </div>
  );
}
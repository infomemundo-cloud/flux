import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Building2, Loader2, Save, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { updateOrganization, uploadOrgLogo } from "@/lib/orgs.functions";
import { friendlyError } from "@/lib/friendly-error";
import { Input } from "@/components/ui/input";
import { InfoTip } from "@/components/info-tip";

const ACCEPTED = ["image/png", "image/jpeg", "image/svg+xml", "image/webp"];
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * Identidade e informações da organização (aba Geral):
 * - Bloco superior compacto: preview do logo (object-contain) + ações explícitas;
 * - Bloco de dados: nome editável + slug somente-leitura (com InfoTip);
 * - Rodapé com indicador de alterações pendentes e botão Salvar.
 */
export function OrgIdentitySection({
  orgId,
  orgSlug,
  orgName,
  orgLogoUrl,
}: {
  orgId: string;
  orgSlug: string;
  orgName: string;
  orgLogoUrl: string | null;
}) {
  const qc = useQueryClient();
  const updateFn = useServerFn(updateOrganization);
  const uploadFn = useServerFn(uploadOrgLogo);
  const fileRef = useRef<HTMLInputElement>(null);

  const [nameDraft, setNameDraft] = useState(orgName);
  const [logoDraft, setLogoDraft] = useState<string | null>(orgLogoUrl);
  const [localPreview, setLocalPreview] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (localPreview) URL.revokeObjectURL(localPreview);
    };
  }, [localPreview]);

  const dirty = nameDraft.trim() !== orgName || logoDraft !== orgLogoUrl;

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(new Error("Falha ao ler o arquivo"));
        reader.readAsDataURL(file);
      });
      return uploadFn({
        data: { orgId, fileBase64: base64, mimeType: file.type as any },
      });
    },
    onSuccess: (r) => {
      setLogoDraft(r.url);
      setLocalPreview(null);
      toast.success("Logotipo enviado — clique em Salvar para confirmar.");
    },
    onError: (e) => {
      setLocalPreview(null);
      toast.error(friendlyError(e));
    },
  });

  const save = useMutation({
    mutationFn: () =>
      updateFn({ data: { orgId, name: nameDraft.trim(), logoUrl: logoDraft } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["org", orgSlug] });
      toast.success("Configurações atualizadas com sucesso");
    },
    onError: (e) => toast.error(friendlyError(e)),
  });

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!ACCEPTED.includes(file.type)) {
      toast.error("Formato inválido. Use PNG, JPG, SVG ou WEBP.");
      return;
    }
    if (file.size > MAX_BYTES) {
      toast.error("Arquivo excede o limite de 2MB.");
      return;
    }
    setLocalPreview(URL.createObjectURL(file));
    upload.mutate(file);
  };

  const removeLogo = () => {
    setLogoDraft(null);
    setLocalPreview(null);
  };

  const preview = localPreview ?? logoDraft;
  const canRemove = !!logoDraft || !!localPreview;

  return (
    <div className="card-elevated overflow-hidden">
      {/* Identidade visual — bloco horizontal compacto */}
      <div className="p-4 sm:p-5">
        <div className="flex flex-col gap-3.5 sm:flex-row sm:items-center sm:gap-4">
          <div className="relative grid h-16 w-16 shrink-0 place-items-center overflow-hidden rounded-xl border border-dashed border-border bg-secondary/40 p-1.5 sm:h-[76px] sm:w-[76px]">
            {preview ? (
              <img
                src={preview}
                alt="Logotipo da organização"
                className="h-full w-full rounded-md object-contain"
              />
            ) : (
              <Building2 className="h-6 w-6 text-muted-foreground sm:h-7 sm:w-7" />
            )}
            {upload.isPending && (
              <span className="absolute inset-0 grid place-items-center bg-black/40">
                <Loader2 className="h-5 w-5 animate-spin text-white" />
              </span>
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-2">
            <div>
              <div className="text-sm font-semibold text-foreground">Identidade visual</div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                PNG, JPG, SVG ou WEBP · até 2 MB
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                accept={ACCEPTED.join(",")}
                onChange={handleFile}
                className="hidden"
              />
              <button
                type="button"
                disabled={upload.isPending}
                onClick={() => fileRef.current?.click()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition hover:bg-secondary disabled:opacity-60"
              >
                <Upload className="h-3.5 w-3.5 shrink-0" />
                {preview ? "Alterar logo" : "Enviar logo"}
              </button>
              {canRemove && (
                <button
                  type="button"
                  disabled={upload.isPending}
                  onClick={removeLogo}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/70 px-2.5 text-xs font-medium text-muted-foreground transition hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  Remover
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Informações da organização */}
      <div className="border-t border-border/50 p-4 sm:p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="org-name-input" className="text-xs font-medium text-muted-foreground">
              Nome da organização
            </label>
            <Input
              id="org-name-input"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder="Nome da organização"
              maxLength={120}
            />
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor="org-slug-input"
              className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
            >
              Slug da organização
              <InfoTip text="O slug é o identificador único da URL e não pode ser alterado após a criação." />
            </label>
            <Input id="org-slug-input" value={orgSlug} disabled className="font-mono text-xs" />
          </div>
        </div>
      </div>

      {/* Rodapé de ação */}
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border/50 bg-muted/25 px-4 py-3 sm:px-5">
        {dirty && (
          <span className="mr-auto text-xs font-medium text-amber-600 dark:text-amber-400">
            Alterações não salvas
          </span>
        )}
        <button
          type="button"
          disabled={!dirty || save.isPending || upload.isPending || !nameDraft.trim()}
          onClick={() => save.mutate()}
          className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-foreground transition hover:opacity-90 disabled:opacity-50 sm:w-auto"
        >
          {save.isPending ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Save className="h-3.5 w-3.5" />
          )}
          Salvar alterações
        </button>
      </div>
    </div>
  );
}
import { useState } from "react";
import { Check, Copy, Link2, Share2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  DEFAULT_SHARE_EXPIRATION,
  SHARE_EXPIRATION_OPTIONS,
  isShareExpired,
  type ShareExpiration,
} from "@/lib/share-expiration";
import { setThreadShare, updateThreadShareExpiration } from "@/lib/threads";

type Props = {
  threadId: string;
  shareId: string | null;
  shareExpiresAt: string | null;
  disabled?: boolean;
  onChange: () => Promise<void>;
};

export function ShareDialog({ threadId, shareId, shareExpiresAt, disabled, onChange }: Props) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [newExpiration, setNewExpiration] = useState<ShareExpiration>(DEFAULT_SHARE_EXPIRATION);
  const [selectedExpiration, setSelectedExpiration] = useState<ShareExpiration | "">("");
  const expired = Boolean(shareId && isShareExpired(shareExpiresAt));
  const link =
    shareId && typeof window !== "undefined" ? `${window.location.origin}/s/${shareId}` : "";

  async function toggle(on: boolean, expiration = newExpiration) {
    setBusy(true);
    try {
      await setThreadShare(threadId, on, expiration);
      await onChange();
      toast.success(on ? "Enlace creado." : "Dejaste de compartir esta conversación.");
    } catch {
      toast.error("No se pudo cambiar el enlace.");
    } finally {
      setBusy(false);
    }
  }

  async function changeExpiration() {
    if (!selectedExpiration) return;
    setBusy(true);
    try {
      await updateThreadShareExpiration(threadId, selectedExpiration);
      await onChange();
      setSelectedExpiration("");
      toast.success("Vigencia actualizada.");
    } catch {
      toast.error("No se pudo actualizar la vigencia.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("No se pudo copiar. Mantén presionado el enlace para copiarlo.");
    }
  }

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="gap-1.5 text-muted-foreground"
          disabled={disabled}
          aria-label="Compartir"
        >
          <Share2 className="size-4" />
          <span className="hidden sm:inline">Compartir</span>
          {shareId && !expired && (
            <span className="size-1.5 rounded-full bg-primary" aria-label="Compartida" />
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display">Compartir conversación</DialogTitle>
          <DialogDescription>
            Quien tenga el enlace podrá leer esta conversación, incluidos los mensajes que agregues
            después. No podrá escribir ni ver tus instrucciones.
          </DialogDescription>
        </DialogHeader>
        {shareId && !expired ? (
          <div className="flex flex-col gap-4">
            <div className="flex gap-2">
              <Input
                readOnly
                value={link}
                onFocus={(e) => e.currentTarget.select()}
                aria-label="Enlace para compartir"
              />
              <Button onClick={copy} className="shrink-0 gap-1.5">
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                {copied ? "Copiado" : "Copiar"}
              </Button>
            </div>
            <p className="text-sm text-muted-foreground" role="status">
              Vigencia: {shareExpiresAt ? formatExpiration(shareExpiresAt) : "Sin vencimiento"}
            </p>
            <div className="flex flex-col gap-2">
              <label htmlFor="share-expiration-update" className="text-sm font-medium">
                Cambiar vigencia
              </label>
              <select
                id="share-expiration-update"
                className="h-10 rounded-md border bg-background px-3 text-sm"
                value={selectedExpiration}
                onChange={(e) =>
                  setSelectedExpiration(e.currentTarget.value as ShareExpiration | "")
                }
                disabled={busy}
              >
                <option value="">Elige una vigencia</option>
                {SHARE_EXPIRATION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <Button disabled={busy || !selectedExpiration} onClick={changeExpiration}>
                Guardar vigencia
              </Button>
            </div>
            <Button
              variant="ghost"
              className="self-start text-destructive"
              disabled={busy}
              onClick={() => toggle(false)}
            >
              Dejar de compartir
            </Button>
          </div>
        ) : shareId ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground" role="status">
              Este enlace venció el{" "}
              {shareExpiresAt ? formatExpiration(shareExpiresAt) : "y ya no está disponible"}.
            </p>
            <ExpirationSelect
              id="share-expiration-renew"
              value={newExpiration}
              onChange={setNewExpiration}
            />
            <Button
              className="bg-sun gap-2 self-start rounded-full"
              disabled={busy}
              onClick={() => toggle(true)}
            >
              <Link2 className="size-4" /> Crear enlace nuevo
            </Button>
            <Button
              variant="ghost"
              className="self-start text-destructive"
              disabled={busy}
              onClick={() => toggle(false)}
            >
              Revocar enlace vencido
            </Button>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <ExpirationSelect
              id="share-expiration-new"
              value={newExpiration}
              onChange={setNewExpiration}
            />
            <Button
              className="bg-sun gap-2 rounded-full"
              disabled={busy}
              onClick={() => toggle(true)}
            >
              <Link2 className="size-4" /> Crear enlace
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ExpirationSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: ShareExpiration;
  onChange: (value: ShareExpiration) => void;
}) {
  return (
    <div className="flex w-full flex-col gap-2">
      <label htmlFor={id} className="text-sm font-medium">
        Vigencia del enlace
      </label>
      <select
        id={id}
        className="h-10 rounded-md border bg-background px-3 text-sm"
        value={value}
        onChange={(e) => onChange(e.currentTarget.value as ShareExpiration)}
      >
        {SHARE_EXPIRATION_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function formatExpiration(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "fecha no válida"
    : date.toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" });
}

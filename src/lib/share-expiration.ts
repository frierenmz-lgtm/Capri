export const SHARE_EXPIRATION_OPTIONS = [
  { value: "24h", label: "24 horas" },
  { value: "7d", label: "7 días" },
  { value: "30d", label: "30 días" },
  { value: "never", label: "Sin vencimiento" },
] as const;

export type ShareExpiration = (typeof SHARE_EXPIRATION_OPTIONS)[number]["value"];
export const DEFAULT_SHARE_EXPIRATION: ShareExpiration = "7d";
export const MAX_SIGNED_ATTACHMENT_SECONDS = 60 * 60;

const DURATION_MS: Record<Exclude<ShareExpiration, "never">, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

export function getShareExpiresAt(expiration: ShareExpiration, now = new Date()): string | null {
  if (expiration === "never") return null;
  return new Date(now.getTime() + DURATION_MS[expiration]).toISOString();
}

/** Null preserves legacy/no-expiry links; malformed timestamps fail closed. */
export function isShareExpired(expiresAt: string | null, now = new Date()): boolean {
  if (expiresAt === null) return false;
  const timestamp = Date.parse(expiresAt);
  return !Number.isFinite(timestamp) || timestamp <= now.getTime();
}

export function isSharedThreadAvailable(
  row: { share_expires_at?: string | null } | null,
  now = new Date(),
): boolean {
  return row !== null && !isShareExpired(row.share_expires_at ?? null, now);
}

/** Keep private attachment URLs from outliving the shared link. */
export function signedAttachmentLifetimeSeconds(
  expiresAt: string | null,
  now = new Date(),
): number | null {
  if (expiresAt === null) return MAX_SIGNED_ATTACHMENT_SECONDS;
  const timestamp = Date.parse(expiresAt);
  if (!Number.isFinite(timestamp)) return null;
  const secondsRemaining = Math.floor((timestamp - now.getTime()) / 1000);
  if (secondsRemaining <= 0) return null;
  return Math.min(MAX_SIGNED_ATTACHMENT_SECONDS, secondsRemaining);
}

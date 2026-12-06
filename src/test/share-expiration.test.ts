import { describe, expect, it } from "vitest";
import {
  DEFAULT_SHARE_EXPIRATION,
  MAX_SIGNED_ATTACHMENT_SECONDS,
  getShareExpiresAt,
  isShareExpired,
  isSharedThreadAvailable,
  signedAttachmentLifetimeSeconds,
} from "@/lib/share-expiration";

const now = new Date("2026-12-06T12:00:00.000Z");

describe("vigencia de enlaces compartidos", () => {
  it("usa siete días como opción predeterminada", () => {
    expect(DEFAULT_SHARE_EXPIRATION).toBe("7d");
    expect(getShareExpiresAt(DEFAULT_SHARE_EXPIRATION, now)).toBe("2026-12-13T12:00:00.000Z");
  });

  it("calcula las opciones de 24 horas, 7 días y 30 días", () => {
    expect(getShareExpiresAt("24h", now)).toBe("2026-12-07T12:00:00.000Z");
    expect(getShareExpiresAt("7d", now)).toBe("2026-12-13T12:00:00.000Z");
    expect(getShareExpiresAt("30d", now)).toBe("2027-01-05T12:00:00.000Z");
  });

  it("mantiene sin vencimiento los enlaces nuevos elegidos así y los enlaces legacy", () => {
    expect(getShareExpiresAt("never", now)).toBeNull();
    expect(isShareExpired(null, now)).toBe(false);
  });

  it("considera activos los enlaces futuros y vencidos los expirados o en el límite", () => {
    expect(isShareExpired("2026-12-06T12:00:01.000Z", now)).toBe(false);
    expect(isShareExpired("2026-12-06T11:59:59.000Z", now)).toBe(true);
    expect(isShareExpired("2026-12-06T12:00:00.000Z", now)).toBe(true);
    expect(isShareExpired("fecha-inválida", now)).toBe(true);
  });

  it("la ruta pública solo sirve resultados activos; los revocados no tienen fila", () => {
    expect(isSharedThreadAvailable({ share_expires_at: "2026-12-06T12:00:01.000Z" }, now)).toBe(
      true,
    );
    expect(isSharedThreadAvailable({ share_expires_at: "2026-12-06T11:59:59.000Z" }, now)).toBe(
      false,
    );
    expect(isSharedThreadAvailable({ share_expires_at: null }, now)).toBe(true);
    expect(isSharedThreadAvailable({}, now)).toBe(true);
    expect(isSharedThreadAvailable(null, now)).toBe(false);
  });

  it("no permite que la URL firmada del adjunto sobreviva al enlace", () => {
    expect(signedAttachmentLifetimeSeconds(null, now)).toBe(MAX_SIGNED_ATTACHMENT_SECONDS);
    expect(signedAttachmentLifetimeSeconds("2026-12-06T12:05:00.000Z", now)).toBe(300);
    expect(signedAttachmentLifetimeSeconds("2026-12-06T12:00:00.500Z", now)).toBeNull();
    expect(signedAttachmentLifetimeSeconds("fecha-inválida", now)).toBeNull();
  });
});

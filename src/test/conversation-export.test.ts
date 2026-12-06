import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import {
  buildConversationArchive,
  fetchAllPages,
  loadConversationArchive,
  safeSourceUrl,
  type ConversationExportMessage,
  type ConversationExportThread,
} from "@/lib/conversation-export";

const exportedAt = "2026-12-05T12:00:00.000Z";

function thread(id = "thread-1"): ConversationExportThread {
  return { id, title: "Conversación de prueba", created_at: "2026-12-01T10:00:00.000Z" };
}

function message(parts: Json, threadId = "thread-1"): ConversationExportMessage {
  return {
    id: "row-1",
    message_id: "message-1",
    thread_id: threadId,
    role: "user",
    parts,
    created_at: "2026-12-01T10:05:00.000Z",
  };
}

function queryReturning(response: { data: unknown[] | null; error: unknown }) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    order: vi.fn(),
    range: vi.fn(async () => response),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.order.mockReturnValue(query);
  return query;
}

describe("exportación estructurada de conversaciones", () => {
  it("incluye una lista vacía cuando la cuenta no tiene conversaciones", () => {
    expect(buildConversationArchive([], [], exportedAt)).toEqual({
      format: "capri-conversations",
      version: 1,
      exportedAt,
      conversations: [],
    });
  });

  it("conserva datos y texto del mensaje, pero oculta URLs sensibles dentro del cuerpo", () => {
    const archive = buildConversationArchive(
      [thread()],
      [
        message([
          { type: "text", text: "Hola" },
          { type: "text", text: "¿En qué te ayudo?" },
          {
            type: "text",
            text: "Token: https://example.com/callback?access_token=body-secret. OTP: https://example.com/callback?sms_one_time_code=654321.",
          },
          {
            type: "text",
            text: "Guía: https://example.com/docs/code/examples?token_count=4&signature_algorithm=RS256.",
          },
          {
            type: "text",
            text: "Verificación: [abrir](https://example.com/verify/123456).",
          },
          {
            type: "text",
            text: "CSRF: https://example.com/callback?csrf_token=csrf-body. Recovery: https://example.com/callback?recovery_token=recovery-body. Firma: https://example.com/callback?signing_key=signing-body.",
          },
        ]),
      ],
      exportedAt,
    );

    expect(archive.conversations[0]).toMatchObject({
      id: "thread-1",
      title: "Conversación de prueba",
      createdAt: "2026-12-01T10:00:00.000Z",
      messages: [
        {
          id: "message-1",
          createdAt: "2026-12-01T10:05:00.000Z",
          role: "user",
          content:
            "Hola\n\n¿En qué te ayudo?\n\nToken: [URL omitida]. OTP: [URL omitida].\n\nGuía: https://example.com/docs/code/examples?token_count=4&signature_algorithm=RS256.\n\nVerificación: [abrir]([URL omitida]).\n\nCSRF: [URL omitida]. Recovery: [URL omitida]. Firma: [URL omitida].",
          attachments: [],
          sources: [],
        },
      ],
    });
    expect(JSON.stringify(archive)).not.toContain("body-secret");
    expect(JSON.stringify(archive)).not.toContain("csrf-body");
    expect(JSON.stringify(archive)).not.toContain("recovery-body");
    expect(JSON.stringify(archive)).not.toContain("signing-body");
  });

  it("exporta adjuntos por nombre y MIME, nunca por URL o contenido binario", () => {
    const archive = buildConversationArchive(
      [thread()],
      [
        message([
          {
            type: "file",
            filename: "foto.png",
            mediaType: "image/png",
            url: "capri-image://account/private-image.png",
            data: "data:image/png;base64,contenido-no-exportable",
          },
          { type: "file", url: "data:application/pdf;base64,contenido-no-exportable" },
        ]),
      ],
      exportedAt,
    );
    const serialized = JSON.stringify(archive);

    expect(archive.conversations[0]?.messages[0]?.attachments).toEqual([
      { name: "foto.png", mimeType: "image/png" },
      { name: "Archivo sin nombre", mimeType: "application/octet-stream" },
    ]);
    expect(serialized).not.toContain("capri-image://");
    expect(serialized).not.toContain("data:image");
    expect(serialized).not.toContain("contenido-no-exportable");
  });

  it("incluye URL de fuentes HTTP(S), pero descarta URL firmadas o con tokens", () => {
    const archive = buildConversationArchive(
      [thread()],
      [
        message([
          {
            type: "source-url",
            title: "Fuente abierta",
            url: "https://example.com/articulo?q=capri",
          },
          {
            type: "source-url",
            title: "Enlace temporal",
            url: "https://storage.example.com/storage/v1/object/sign/chat-images/file.png?token=temporary",
          },
          {
            type: "source-url",
            title: "Enlace con credencial",
            url: "https://example.com/recurso?access_token=temporary",
          },
          { type: "source-url", title: "No web", url: "capri-image://account/image.png" },
        ]),
      ],
      exportedAt,
    );
    const serialized = JSON.stringify(archive);

    expect(archive.conversations[0]?.messages[0]?.sources).toEqual([
      { title: "Fuente abierta", url: "https://example.com/articulo?q=capri" },
    ]);
    expect(serialized).not.toContain("temporary");
    expect(safeSourceUrl("javascript:alert(1)")).toBeNull();
    expect(safeSourceUrl("https://user:password@example.com/")).toBeNull();
  });

  it.each([
    "sessionid",
    "session_id",
    "token_hash",
    "code",
    "oauth_signature",
    "oauth_token",
    "auth_token",
    "OAUTH-TOKEN",
    "Auth.Token",
    "authorization__token",
    "OAuthSignature",
    "auth_code",
    "oobCode",
    "oob_code",
    "OobCode",
    "OOB_CODE",
    "oob-code",
    "OOB.Code",
    "oob code",
    "otp",
    "OTP",
    "o-t-p",
    "auth_otp",
    "one_time_code",
    "one-time-code",
    "oneTimeCode",
    "ONE.TIME.CODE",
    "one_time_passcode",
    "one-time-passcode",
    "oneTimePasscode",
    "ONE.TIME.PASSCODE",
    "mfa_one_time_code",
    "X-Amz-Signature",
  ])(
    "descarta URLs cuyo query string o fragmento contiene el parámetro sensible %s",
    (parameter) => {
      expect(safeSourceUrl(`https://example.com/recurso?${parameter}=secret-value`)).toBeNull();
      expect(safeSourceUrl(`https://example.com/recurso#${parameter}=secret-value`)).toBeNull();
    },
  );

  it.each([
    "verification_code",
    "Verification_Code",
    "VERIFICATION_CODE",
    "VERIFICATION-CODE",
    "Verification.Code",
    "VerificationCode",
    "mfa_code",
    "Mfa_Code",
    "MFA_CODE",
    "MFA-CODE",
    "Mfa.Code",
    "MfaCode",
    "otp_code",
    "Otp_Code",
    "OTP_CODE",
    "OTP-CODE",
    "Otp.Code",
    "OtpCode",
  ])("descarta URLs cuyo query string o fragmento contiene el alias sensible %s", (parameter) => {
    expect(safeSourceUrl(`https://example.com/recurso?${parameter}=secret-value`)).toBeNull();
    expect(safeSourceUrl(`https://example.com/recurso#${parameter}=secret-value`)).toBeNull();
  });

  it.each([
    "/reset-password/opaque-reset-token",
    "/password_reset/opaque-reset-token",
    "/magic-link/opaque-login-token",
    "/email/verify/123456",
    "/auth/verify/opaque-verification-code",
    "/api/v1/auth/verify/opaque-verification-code",
    "/oauth/callback/opaque-auth-code",
    "/api/token/opaque-value",
    "/api/one_time_code/opaque-value",
    "/api/credentials/token%3Dopaque-value",
    "/api/%2561uth%252Fverify/opaque-verification-code",
  ])("descarta rutas de credenciales reconocibles: %s", (path) => {
    expect(safeSourceUrl(`https://example.com${path}`)).toBeNull();
  });

  it.each([
    "/verification_code/opaque-code",
    "/VERIFICATION-CODE/opaque-code",
    "/Verification.Code/opaque-code",
    "/VerificationCode/opaque-code",
    "/mfa_code/opaque-code",
    "/MFA-CODE/opaque-code",
    "/Mfa.Code/opaque-code",
    "/MfaCode/opaque-code",
    "/otp_code/opaque-code",
    "/OTP-CODE/opaque-code",
    "/Otp.Code/opaque-code",
    "/OtpCode/opaque-code",
  ])("descarta segmentos de ruta con alias sensible: %s", (path) => {
    expect(safeSourceUrl(`https://example.com${path}`)).toBeNull();
  });

  it("conserva parámetros inocuos y rutas opacas, y descarta etiquetas explícitas de códigos", () => {
    const url =
      "https://example.com/docs/eyJhbGciOiJub25lIn0.opaque-token-segment/guide?q=guide&otp_enabled=true&one_time_code_enabled=false&country_code=MX";

    expect(safeSourceUrl(url)).toBe(url);
    for (const harmlessUrl of [
      "https://example.com/api/code/lookup",
      "https://example.com/docs/code/examples",
      "https://example.com/docs/verify/examples",
      "https://example.com/verify/help",
      "https://example.com/session/new",
      "https://example.com/settings?password_policy=strong",
      "https://example.com/search?token_count=12&signature_algorithm=EdDSA&country_code=MX&otp_enabled=true&one_time_code_enabled=false#token_count=5&signature_algorithm=EdDSA",
    ]) {
      expect(safeSourceUrl(harmlessUrl)).toBe(harmlessUrl);
    }
    expect(safeSourceUrl("https://example.com/verify/123456")).toBeNull();
    expect(safeSourceUrl("https://example.com/api/v1/verify/opaque-code")).toBeNull();
    expect(safeSourceUrl("https://example.com/settings?password=123456")).toBeNull();
    expect(safeSourceUrl("https://example.com/settings?new_password=123456")).toBeNull();
    expect(safeSourceUrl("https://example.com/session/opaque-session-token")).toBeNull();
    const explicitCodeAliases = [
      "verify_code",
      "verifycode",
      "VERIFY-CODE",
      "Verify.Code",
      "email_otp",
      "emailotp",
      "EMAIL-OTP",
      "Email.Otp",
      "email_one_time_code",
      "EMAIL-ONE-TIME-CODE",
      "Email.One.Time.Code",
      "sms_one_time_code",
      "SMS-ONE-TIME-CODE",
      "Sms.One.Time.Code",
      "phone_one_time_code",
      "PHONE-ONE-TIME-CODE",
      "Phone.One.Time.Code",
      "auth_verification_code",
      "email_verification_code",
      "phone_verification_code",
      "sms_verification_code",
      "email_code",
      "sms_code",
      "phone_code",
      "mobile_code",
      "sms_otp",
      "phone_otp",
      "totp",
      "verification_pin",
      "verify_pin",
      "mfa_pin",
      "confirmation_code",
      "confirm_code",
      "activation_code",
      "recovery_code",
      "backup_code",
      "security_code",
      "csrf_token",
      "recovery_token",
      "signing_key",
    ];

    for (const alias of explicitCodeAliases) {
      expect(safeSourceUrl(`https://example.com/recurso?${alias}=123456`)).toBeNull();
      expect(safeSourceUrl(`https://example.com/recurso#${alias}=123456`)).toBeNull();
      expect(safeSourceUrl(`https://example.com/api/${alias}/123456`)).toBeNull();
    }
  });

  it("conserva query params comunes que no contienen credenciales", () => {
    const url =
      "https://example.com/search?q=capri&page=2&lang=es&utm_source=mail&country_code=MX&author=Kiri";

    expect(safeSourceUrl(url)).toBe(url);
  });

  it("ignora mensajes que no pertenecen a una conversación exportada", () => {
    const archive = buildConversationArchive(
      [thread("owned-thread")],
      [
        message([{ type: "text", text: "mensaje propio" }], "owned-thread"),
        message([{ type: "text", text: "otro" }], "other-thread"),
      ],
      exportedAt,
    );

    expect(archive.conversations).toHaveLength(1);
    expect(archive.conversations[0]?.messages.map((item) => item.content)).toEqual([
      "mensaje propio",
    ]);
  });

  it("consulta solo las filas del usuario autenticado y no consulta si falta la sesión", async () => {
    const threadsQuery = queryReturning({ data: [thread()], error: null });
    const messagesQuery = queryReturning({ data: [], error: null });
    const client = {
      auth: {
        getUser: vi.fn(async () => ({ data: { user: { id: "owner-1" } }, error: null })),
      },
      from: vi.fn((table: string) => (table === "threads" ? threadsQuery : messagesQuery)),
    } as unknown as SupabaseClient<Database>;

    const archive = await loadConversationArchive(client, exportedAt);
    expect(archive.conversations).toHaveLength(1);
    expect(threadsQuery.eq).toHaveBeenCalledWith("user_id", "owner-1");
    expect(messagesQuery.eq).toHaveBeenCalledWith("user_id", "owner-1");

    const signedOutClient = {
      auth: {
        getUser: vi.fn(async () => ({ data: { user: null }, error: null })),
      },
      from: vi.fn(),
    } as unknown as SupabaseClient<Database>;
    await expect(loadConversationArchive(signedOutClient, exportedAt)).rejects.toThrow(
      "Inicia sesión para exportar tus conversaciones.",
    );
    expect(signedOutClient.from).not.toHaveBeenCalled();
  });
});

describe("paginación de exportación", () => {
  it("acumula páginas completas hasta la última página", async () => {
    const loadPage = vi.fn(async (from: number) => {
      if (from === 0) return { data: ["a", "b"], error: null };
      return { data: ["c"], error: null };
    });

    await expect(fetchAllPages(loadPage, 2)).resolves.toEqual(["a", "b", "c"]);
    expect(loadPage).toHaveBeenCalledTimes(2);
    expect(loadPage).toHaveBeenNthCalledWith(1, 0, 1);
    expect(loadPage).toHaveBeenNthCalledWith(2, 2, 3);
  });

  it("rechaza el conjunto completo si una página falla, en vez de devolver un archivo parcial", async () => {
    const failure = new Error("lectura incompleta");
    const loadPage = vi.fn(async (from: number) =>
      from === 0 ? { data: ["a", "b"], error: null } : { data: null, error: failure },
    );

    await expect(fetchAllPages(loadPage, 2)).rejects.toBe(failure);
    expect(loadPage).toHaveBeenCalledTimes(2);
  });
});

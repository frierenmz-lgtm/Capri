import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserClient } from "@/lib/auth-request.server";
import {
  MAX_CLIENT_ERROR_REPORTS_PER_DAY,
  handleLogError,
  persistErrorLog,
  redactErrorText,
  truncateErrorText,
} from "@/lib/error-log.server";

const authenticateMock = vi.hoisted(() => vi.fn());
const insertMock = vi.hoisted(() =>
  vi.fn(async (_row: Record<string, unknown>) => ({ error: null })),
);

function insertedRow(): Record<string, unknown> {
  const call = insertMock.mock.calls[0];
  expect(call).toBeDefined();
  return (call?.[0] ?? {}) as Record<string, unknown>;
}

vi.mock("@/lib/auth-request.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-request.server")>()),
  authenticate: authenticateMock,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: () => ({ insert: insertMock }) },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { access_token: "token-test" } } }) },
  },
}));

function fakeUserClient(count: number | null, countError = false) {
  const gte = vi.fn(async () => ({
    count,
    error: countError ? new Error("conteo falló") : null,
  }));
  const eq = vi.fn(() => ({ gte }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { from } as unknown as UserClient;
}

function logErrorRequest(body: unknown) {
  return new Request("http://localhost/api/log-error", {
    method: "POST",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("redacción sin datos sensibles", () => {
  it("quita claves, tokens y credenciales del texto", () => {
    const text = redactErrorText(
      "Groq falló con sk-abc123def456 y Bearer xyz.123 y api_key=secreto y sb_secret_abc y password: hunter2",
    );
    expect(text).not.toContain("sk-abc123def456");
    expect(text).not.toContain("xyz.123");
    expect(text).not.toContain("secreto");
    expect(text).not.toContain("sb_secret_abc");
    expect(text).not.toContain("hunter2");
    expect(text).toContain("[redacted]");
    expect(text).toContain("Groq falló");
  });

  it("deja intacto el texto normal", () => {
    expect(redactErrorText("chat stream error: timeout")).toBe("chat stream error: timeout");
  });

  it("recorta el mensaje y el stack a su tope", () => {
    expect(truncateErrorText("x".repeat(600), 500)).toHaveLength(500);
    expect(truncateErrorText("corto", 500)).toBe("corto");
  });
});

describe("POST /api/log-error", () => {
  beforeEach(() => {
    authenticateMock.mockReset();
    insertMock.mockClear();
  });

  it("devuelve 401 sin sesión", async () => {
    authenticateMock.mockResolvedValue({ error: new Response("no", { status: 401 }) });
    const res = await handleLogError(logErrorRequest({ area: "test-401", message: "boom" }));
    expect(res.status).toBe(401);
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("devuelve 400 con un reporte inválido", async () => {
    authenticateMock.mockResolvedValue({ supabase: fakeUserClient(0), userId: "user-1" });
    for (const body of [
      {},
      { area: "test-400", message: "" },
      { area: "", message: "boom" },
      { area: "test-400", message: "x".repeat(2001) },
      { area: "test-400", message: "boom", stack: 123 },
    ]) {
      const res = await handleLogError(logErrorRequest(body));
      expect(res.status).toBe(400);
    }
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("devuelve 429 al llegar a 50 reportes en 24 horas sin guardar", async () => {
    authenticateMock.mockResolvedValue({
      supabase: fakeUserClient(MAX_CLIENT_ERROR_REPORTS_PER_DAY),
      userId: "user-1",
    });
    const res = await handleLogError(
      logErrorRequest({ area: "test-429", message: "boom" }),
    );
    expect(res.status).toBe(429);
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("guarda el reporte redactado con el usuario y el origen", async () => {
    authenticateMock.mockResolvedValue({ supabase: fakeUserClient(0), userId: "user-1" });
    const res = await handleLogError(
      logErrorRequest({
        area: "test-200",
        message: "falló con sk-abc123def456",
        stack: "Error: boom\n  at x",
        route: "/chat",
      }),
    );
    expect(res.status).toBe(200);
    expect(insertMock).toHaveBeenCalledTimes(1);
    const row = insertedRow();
    expect(row["user_id"]).toBe("user-1");
    expect(row["source"]).toBe("client");
    expect(row["area"]).toBe("test-200");
    expect(row["message"]).toContain("[redacted]");
    expect(row["message"]).not.toContain("sk-abc123def456");
    expect(row["route"]).toBe("/chat");
  });

  it("si el conteo falla, el reporte sigue guardándose (fails open)", async () => {
    authenticateMock.mockResolvedValue({
      supabase: fakeUserClient(null, true),
      userId: "user-1",
    });
    const res = await handleLogError(
      logErrorRequest({ area: "test-fails-open", message: "boom" }),
    );
    expect(res.status).toBe(200);
    expect(insertMock).toHaveBeenCalledTimes(1);
  });

  it("deduplica el mismo error dos veces seguidas", async () => {
    authenticateMock.mockResolvedValue({ supabase: fakeUserClient(0), userId: "user-1" });
    const body = { area: "test-dedupe", message: "mismo error" };
    expect((await handleLogError(logErrorRequest(body))).status).toBe(200);
    expect((await handleLogError(logErrorRequest(body))).status).toBe(200);
    expect(insertMock).toHaveBeenCalledTimes(1);
  });
});

describe("persistErrorLog del servidor", () => {
  beforeEach(() => {
    insertMock.mockClear();
  });

  it("guarda el error del servidor sin usuario y sin lanzar si la inserción falla", async () => {
    await persistErrorLog({
      area: "test-server",
      message: "chat stream error",
      stack: "Error: timeout",
      source: "server",
    });
    expect(insertMock).toHaveBeenCalledTimes(1);
    const row = insertedRow();
    expect(row["user_id"]).toBeNull();
    expect(row["source"]).toBe("server");
  });
});

describe("reporte de errores del navegador", () => {
  async function freshReporting() {
    vi.resetModules();
    return await import("@/lib/client-error-reporting");
  }

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("envía el error con su ruta y el token de sesión", async () => {
    const mod = await freshReporting();
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    mod.reportClientError(new Error("boom en el cliente"), "test-client");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/log-error");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe(
      "Bearer token-test",
    );
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body["message"]).toBe("boom en el cliente");
    expect(body["area"]).toBe("test-client");
    expect(body["route"]).toBe("/");
  });

  it("limita a un reporte por cada 5 segundos", async () => {
    const mod = await freshReporting();
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    mod.reportClientError(new Error("uno"), "test-throttle");
    mod.reportClientError(new Error("dos"), "test-throttle");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("captura errores de ventana y rechazos no manejados una sola vez aunque se instale dos veces", async () => {
    const mod = await freshReporting();
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    mod.installClientErrorReporting();
    mod.installClientErrorReporting();
    window.dispatchEvent(
      new window.ErrorEvent("error", { error: new Error("boom de ventana") }),
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse(
      (fetchMock.mock.calls[0]?.[1] as RequestInit).body as string,
    ) as Record<string, unknown>;
    expect(body["area"]).toBe("window_error");
    expect(body["message"]).toBe("boom de ventana");
  });
});

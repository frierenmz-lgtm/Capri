import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserClient } from "@/lib/auth-request.server";

const authenticateMock = vi.hoisted(() => vi.fn());
const streamTextMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth-request.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-request.server")>()),
  authenticate: authenticateMock,
}));

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  streamText: streamTextMock,
}));

import { handleChat } from "@/lib/chat.server";

type Write = {
  table: string;
  op: string;
  values?: unknown;
  eqs?: [string, unknown][];
  ids?: unknown[];
};

function fakeSupabase(opts: {
  thread?: Record<string, unknown> | null;
  settings?: Record<string, unknown> | null;
  memories?: unknown[];
  memoryError?: Error | null;
  usageDaily?: Record<string, unknown> | null;
  existingMessage?: Record<string, unknown> | null;
} = {}) {
  const thread =
    opts.thread === undefined
      ? {
          id: "thread-1",
          title: "Nueva conversación",
          custom_instructions: null,
          model: "openai/gpt-oss-120b",
          project_id: null,
        }
      : opts.thread;
  const settings =
    opts.settings === undefined
      ? { default_instructions: null, memory_auto_enabled: true }
      : opts.settings;
  const writes: Write[] = [];
  const rpcCalls: { name: string; args: unknown }[] = [];
  const from = (table: string) => {
    const state = { eqs: [] as [string, unknown][], pendingUpdate: null as unknown };
    const builder: Record<string, (...args: never[]) => unknown> = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        state.eqs.push([col, val]);
        return builder;
      },
      or: () => builder,
      order: () => builder,
      gte: () => builder,
      limit: () =>
        Promise.resolve({
          data: table === "capri_memories" ? (opts.memories ?? []) : [],
          error: table === "capri_memories" ? (opts.memoryError ?? null) : null,
        }),
      maybeSingle: () =>
        Promise.resolve({
          data:
            table === "threads"
              ? thread
              : table === "user_settings"
                ? settings
                : table === "usage_daily"
                  ? (opts.usageDaily ?? null)
                  : table === "messages"
                    ? (opts.existingMessage ?? null)
                    : null,
          error: null,
        }),
      insert: (values: unknown) => {
        writes.push({ table, op: "insert", values });
        return Promise.resolve({ error: null });
      },
      update: (values: unknown) => {
        state.pendingUpdate = values;
        return builder;
      },
      delete: () => builder,
      in: (_col: string, vals: unknown[]) => {
        writes.push({ table, op: "delete", ids: vals });
        return Promise.resolve({ error: null });
      },
      upsert: (values: unknown) => {
        writes.push({ table, op: "upsert", values });
        return Promise.resolve({ error: null });
      },
      then: (resolve: (value: unknown) => void) => {
        if (state.pendingUpdate !== null) {
          writes.push({ table, op: "update", values: state.pendingUpdate, eqs: [...state.eqs] });
          state.pendingUpdate = null;
        }
        resolve({ data: [], count: 0, error: null });
      },
    };
    return builder;
  };
  const rpc = async (name: string, args: unknown) => {
    rpcCalls.push({ name, args });
    return { error: null };
  };
  return {
    supabase: { from, rpc } as unknown as UserClient,
    writes,
    rpcCalls,
  };
}

let finishPromise: Promise<void> | undefined;

function mockChatStream() {
  streamTextMock.mockImplementation((callOpts: { prompt?: string }) => {
    if (typeof callOpts.prompt === "string" && callOpts.prompt.startsWith("Mensaje del usuario:")) {
      return {
        text: Promise.resolve(
          JSON.stringify({
            memories: [
              {
                category: "proyecto",
                content: "Estoy aprendiendo a calcular vigas de concreto armado.",
                importance: 3,
                expiresInDays: null,
              },
            ],
          }),
        ),
      };
    }
    if (typeof callOpts.prompt === "string" && callOpts.prompt.startsWith("Usuario:")) {
      return { text: Promise.resolve("Cálculo de vigas") };
    }
    return {
      toUIMessageStreamResponse: (options: {
        onFinish: (args: { responseMessage: unknown }) => Promise<void>;
      }) => {
        finishPromise = (async () => {
          await options.onFinish({
            responseMessage: {
              id: "assistant-1",
              role: "assistant",
              parts: [{ type: "text", text: "Claro, te explico cómo calcular la viga." }],
            },
          });
        })();
        return new Response("ok", { headers: { "content-type": "text/event-stream" } });
      },
    };
  });
}

function chatRequest(messages: unknown[]) {
  return new Request("http://localhost/api/chat", {
    method: "POST",
    headers: {
      authorization: "Bearer test-token",
      "content-type": "application/json",
    },
    body: JSON.stringify({ threadId: "thread-1", messages }),
  });
}

const longUserMessage = {
  id: "message-1",
  role: "user",
  parts: [{ type: "text", text: "Quiero aprender a calcular vigas de concreto armado." }],
};

function streamTextPrompts() {
  return streamTextMock.mock.calls
    .map((call) => (call[0] as { prompt?: string }).prompt)
    .filter((prompt): prompt is string => typeof prompt === "string");
}

describe("handleChat: camino feliz y errores", () => {
  beforeEach(() => {
    authenticateMock.mockReset();
    streamTextMock.mockReset();
    finishPromise = undefined;
    vi.stubEnv("GROQ_API_KEY", "groq-test-key");
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockChatStream();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("responde 200, guarda el mensaje, registra el uso y al terminar guarda la respuesta, el recuerdo y el título", async () => {
    const { supabase, writes, rpcCalls } = fakeSupabase();
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });

    const response = await handleChat(chatRequest([longUserMessage]));

    expect(response.status).toBe(200);
    await finishPromise;

    const userInsert = writes.find((w) => w.table === "messages" && w.op === "insert");
    expect(userInsert?.values).toMatchObject({ thread_id: "thread-1", role: "user" });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]).toMatchObject({ name: "increment_usage_daily" });

    const assistantUpsert = writes.find((w) => w.table === "messages" && w.op === "upsert");
    expect(assistantUpsert?.values).toMatchObject({ message_id: "assistant-1", role: "assistant" });

    const memoryInsert = writes.find((w) => w.table === "capri_memories" && w.op === "insert");
    expect(memoryInsert?.values).toMatchObject({
      category: "proyecto",
      content: "Estoy aprendiendo a calcular vigas de concreto armado.",
      source: "automatic",
    });

    const threadUpdates = writes.filter((w) => w.table === "threads" && w.op === "update");
    expect(threadUpdates.some((w) => (w.values as { title?: string }).title === "Cálculo de vigas")).toBe(true);
    expect(
      threadUpdates.some(
        (w) => (w.values as { title?: string }).title === "Quiero aprender a calcular vigas de concreto armado.",
      ),
    ).toBe(true);
    expect(threadUpdates.some((w) => "updated_at" in (w.values as object))).toBe(true);
  });

  it("devuelve 404 si la conversación no existe y no llama al modelo", async () => {
    const { supabase, writes } = fakeSupabase({ thread: null });
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });

    const response = await handleChat(chatRequest([longUserMessage]));

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Conversación no encontrada." });
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it("devuelve 500 si falta la clave de Groq", async () => {
    const { supabase } = fakeSupabase();
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });
    vi.stubEnv("GROQ_API_KEY", "");

    const response = await handleChat(chatRequest([longUserMessage]));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Falta configurar la IA." });
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it("sigue respondiendo si cargar recuerdos falla", async () => {
    const { supabase } = fakeSupabase({ memoryError: new Error("base de datos caída") });
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });

    const response = await handleChat(chatRequest([longUserMessage]));

    expect(response.status).toBe(200);
    await finishPromise;
    expect(streamTextMock).toHaveBeenCalled();
  });

  it("devuelve 429 cuando se alcanza el límite diario y no guarda nada", async () => {
    const { supabase, writes } = fakeSupabase({ usageDaily: { chat_messages: 100 } });
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });

    const response = await handleChat(chatRequest([longUserMessage]));

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: "Llegaste al límite de 100 mensajes de hoy. Vuelve mañana.",
    });
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it("no extrae recuerdos si la memoria automática está desactivada", async () => {
    const { supabase, writes } = fakeSupabase({
      settings: { default_instructions: null, memory_auto_enabled: false },
    });
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });

    const response = await handleChat(chatRequest([longUserMessage]));
    expect(response.status).toBe(200);
    await finishPromise;

    expect(streamTextPrompts().some((p) => p.startsWith("Mensaje del usuario:"))).toBe(false);
    expect(writes.some((w) => w.table === "capri_memories")).toBe(false);
  });

  it("no extrae recuerdos de mensajes cortos, pero sí genera el título", async () => {
    const { supabase } = fakeSupabase();
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });
    const shortMessage = {
      id: "message-1",
      role: "user",
      parts: [{ type: "text", text: "Hola" }],
    };

    const response = await handleChat(chatRequest([shortMessage]));
    expect(response.status).toBe(200);
    await finishPromise;

    expect(streamTextPrompts().some((p) => p.startsWith("Mensaje del usuario:"))).toBe(false);
    expect(streamTextPrompts().some((p) => p.startsWith("Usuario:"))).toBe(true);
  });

  it("pasa streamRetries: 2 a la llamada principal y a las de memoria y título", async () => {
    const { supabase } = fakeSupabase();
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });

    const response = await handleChat(chatRequest([longUserMessage]));
    expect(response.status).toBe(200);
    await finishPromise;

    const calls = streamTextMock.mock.calls.map(
      (call) => call[0] as { prompt?: string; streamRetries?: number },
    );
    expect(calls).toHaveLength(3);
    expect(calls.every((call) => call.streamRetries === 2)).toBe(true);
  });

  it("no genera título en el segundo turno, pero sí extrae recuerdos", async () => {
    const { supabase } = fakeSupabase();
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });
    const messages = [
      {
        id: "message-1",
        role: "user",
        parts: [{ type: "text", text: "Quiero aprender a calcular vigas de concreto armado." }],
      },
      { id: "message-2", role: "assistant", parts: [{ type: "text", text: "Claro." }] },
      {
        id: "message-3",
        role: "user",
        parts: [{ type: "text", text: "¿Y cómo se calcula el momento flector máximo?" }],
      },
    ];

    const response = await handleChat(chatRequest(messages));
    expect(response.status).toBe(200);
    await finishPromise;

    expect(streamTextPrompts().some((p) => p.startsWith("Usuario:"))).toBe(false);
    expect(streamTextPrompts().some((p) => p.startsWith("Mensaje del usuario:"))).toBe(true);
  });
});

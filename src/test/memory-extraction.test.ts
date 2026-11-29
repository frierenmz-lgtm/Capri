import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { createGroq } from "@ai-sdk/groq";
import type { UserClient } from "@/lib/auth-request.server";

const streamTextMock = vi.hoisted(() => vi.fn());

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  streamText: streamTextMock,
}));

import { extractAndSaveMemories, generateTitle } from "@/lib/chat.server";

const fakeProvider = (() => ({})) as unknown as ReturnType<typeof createGroq>;

type MemoryRow = {
  id: string;
  category: string;
  content: string;
  source: string;
  importance: number;
  updated_at: string;
};

function memoryRow(overrides: Partial<MemoryRow> = {}): MemoryRow {
  return {
    id: "mem-1",
    category: "proyecto",
    content: "Estoy aprendiendo a calcular vigas de concreto armado.",
    source: "automatic",
    importance: 3,
    updated_at: "2026-11-28T00:00:00.000Z",
    ...overrides,
  };
}

function fakeSupabase(opts: { existing?: MemoryRow[]; all?: MemoryRow[] } = {}) {
  const writes: {
    table: string;
    op: string;
    values?: unknown;
    eqs?: [string, unknown][];
    ids?: unknown[];
  }[] = [];
  const from = (table: string) => {
    const state = {
      eqs: [] as [string, unknown][],
      pendingUpdate: null as unknown,
    };
    const rows = () => (table === "capri_memories" ? (opts.existing ?? []) : []);
    const builder: Record<string, (...args: never[]) => unknown> = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        state.eqs.push([col, val]);
        return builder;
      },
      or: () => builder,
      order: () => builder,
      limit: () => Promise.resolve({ data: rows(), error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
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
      then: (resolve: (value: unknown) => void) => {
        if (state.pendingUpdate !== null) {
          writes.push({ table, op: "update", values: state.pendingUpdate, eqs: [...state.eqs] });
          state.pendingUpdate = null;
        }
        resolve({ data: opts.all ?? rows(), error: null });
      },
    };
    return builder;
  };
  return { supabase: { from } as unknown as UserClient, writes };
}

function extractionJson(memories: unknown) {
  return JSON.stringify({ memories });
}

describe("extracción automática de recuerdos", () => {
  beforeEach(() => {
    streamTextMock.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("guarda hasta tres recuerdos válidos como automáticos", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve(
        extractionJson([
          { category: "proyecto", content: "  Estoy aprendiendo a calcular vigas de concreto.  ", importance: 4, expiresInDays: 30 },
          { category: "preferencia", content: "Prefiero respuestas breves y directas.", importance: 2, expiresInDays: null },
          { category: "objetivo", content: "Quiero aprobar estructuras este semestre.", importance: 5, expiresInDays: null },
        ]),
      ),
    });
    const { supabase, writes } = fakeSupabase();

    await extractAndSaveMemories(fakeProvider, supabase, "user-1", "Estoy aprendiendo a calcular vigas de concreto y prefiero respuestas breves.");

    const inserts = writes.filter((w) => w.op === "insert");
    expect(inserts).toHaveLength(3);
    expect(inserts[0]?.values).toMatchObject({
      user_id: "user-1",
      category: "proyecto",
      content: "Estoy aprendiendo a calcular vigas de concreto.",
      importance: 4,
      source: "automatic",
    });
    const expiresAt = (inserts[0]?.values as { expires_at: string }).expires_at;
    const daysAhead = (new Date(expiresAt).getTime() - Date.now()) / 86400000;
    expect(daysAhead).toBeGreaterThan(29);
    expect(daysAhead).toBeLessThan(31);
    expect((inserts[1]?.values as { expires_at: unknown }).expires_at).toBeNull();
  });

  it("ignora JSON inválido del modelo sin lanzar", async () => {
    streamTextMock.mockReturnValue({ text: Promise.resolve("esto no es JSON {") });
    const { supabase, writes } = fakeSupabase();

    await expect(
      extractAndSaveMemories(fakeProvider, supabase, "user-1", "Un mensaje largo suficiente para extraer recuerdos."),
    ).resolves.toBeUndefined();
    expect(writes).toEqual([]);
  });

  it("ignora respuestas sin arreglo de recuerdos", async () => {
    const { supabase, writes } = fakeSupabase();
    streamTextMock.mockReturnValue({ text: Promise.resolve("{}") });
    await extractAndSaveMemories(fakeProvider, supabase, "user-1", "Un mensaje largo suficiente para extraer recuerdos.");
    streamTextMock.mockReturnValue({ text: Promise.resolve('{"memories":"nada"}') });
    await extractAndSaveMemories(fakeProvider, supabase, "user-1", "Un mensaje largo suficiente para extraer recuerdos.");
    expect(writes).toEqual([]);
  });

  it("descarta recuerdos inválidos y solo guarda los válidos de los tres primeros", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve(
        extractionJson([
          { category: "secreto", content: "Mi contraseña es 1234.", importance: 5, expiresInDays: null },
          { category: "proyecto", content: "Estoy aprendiendo a calcular vigas.", importance: 3, expiresInDays: null },
          { category: "preferencia", content: "corto", importance: 3, expiresInDays: null },
          { category: "objetivo", content: "Quiero aprobar estructuras este semestre.", importance: 3, expiresInDays: null },
        ]),
      ),
    });
    const { supabase, writes } = fakeSupabase();

    await extractAndSaveMemories(fakeProvider, supabase, "user-1", "Un mensaje largo suficiente para extraer recuerdos.");

    // Solo se miran los tres primeros: el válido de la posición 4 queda fuera.
    expect(writes.filter((w) => w.op === "insert")).toHaveLength(1);
    expect(writes[0]?.values).toMatchObject({ category: "proyecto" });
  });

  it("limita importance a 1-5 y expiresInDays a 7-365", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve(
        extractionJson([
          { category: "proyecto", content: "Estoy aprendiendo a calcular vigas de concreto.", importance: 9, expiresInDays: 3 },
          { category: "preferencia", content: "Prefiero respuestas breves y directas.", importance: 0, expiresInDays: 400 },
          { category: "objetivo", content: "Quiero aprobar estructuras este semestre.", importance: "x", expiresInDays: null },
        ]),
      ),
    });
    const { supabase, writes } = fakeSupabase();

    await extractAndSaveMemories(fakeProvider, supabase, "user-1", "Un mensaje largo suficiente para extraer recuerdos.");

    const inserts = writes.filter((w) => w.op === "insert");
    expect(inserts).toHaveLength(3);
    expect((inserts[0]?.values as { importance: number }).importance).toBe(5);
    expect((inserts[0]?.values as { expires_at: unknown }).expires_at).toBeNull();
    expect((inserts[1]?.values as { importance: number }).importance).toBe(1);
    expect((inserts[1]?.values as { expires_at: unknown }).expires_at).toBeNull();
    expect((inserts[2]?.values as { importance: number }).importance).toBe(3);
  });

  it("actualiza un recuerdo duplicado en vez de insertarlo", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve(
        extractionJson([
          { category: "proyecto", content: "Estoy aprendiendo a calcular vigas de concreto armado.", importance: 4, expiresInDays: null },
        ]),
      ),
    });
    const { supabase, writes } = fakeSupabase({
      existing: [memoryRow({ id: "mem-9", content: "Estoy aprendiendo a calcular vigas de concreto." })],
    });

    await extractAndSaveMemories(fakeProvider, supabase, "user-1", "Un mensaje largo suficiente para extraer recuerdos.");

    expect(writes.filter((w) => w.op === "insert")).toHaveLength(0);
    const updates = writes.filter((w) => w.op === "update");
    expect(updates).toHaveLength(1);
    expect(updates[0]?.eqs).toContainEqual(["id", "mem-9"]);
    expect(updates[0]?.values).toMatchObject({
      content: "Estoy aprendiendo a calcular vigas de concreto armado.",
      importance: 4,
    });
  });

  it("no toca un duplicado guardado a mano", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve(
        extractionJson([
          { category: "proyecto", content: "Estoy aprendiendo a calcular vigas de concreto armado.", importance: 4, expiresInDays: null },
        ]),
      ),
    });
    const { supabase, writes } = fakeSupabase({
      existing: [memoryRow({ id: "mem-9", source: "manual" })],
    });

    await extractAndSaveMemories(fakeProvider, supabase, "user-1", "Un mensaje largo suficiente para extraer recuerdos.");

    expect(writes).toEqual([]);
  });

  it("poda recuerdos automáticos viejos cuando hay más de 120", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve(
        extractionJson([
          { category: "proyecto", content: "Estoy aprendiendo a calcular vigas de concreto.", importance: 3, expiresInDays: null },
        ]),
      ),
    });
    const all = [
      memoryRow({ id: "auto-old", source: "automatic", importance: 1, updated_at: "2026-01-01T00:00:00.000Z" }),
      memoryRow({ id: "manual-1", source: "manual", importance: 1, updated_at: "2026-01-02T00:00:00.000Z" }),
      ...Array.from({ length: 119 }, (_, i) =>
        memoryRow({ id: `auto-${i}`, source: "automatic", importance: 2, updated_at: "2026-06-01T00:00:00.000Z" }),
      ),
    ];
    const { supabase, writes } = fakeSupabase({ existing: [], all });

    await extractAndSaveMemories(fakeProvider, supabase, "user-1", "Un mensaje largo suficiente para extraer recuerdos.");

    const deletes = writes.filter((w) => w.op === "delete");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.ids).toEqual(["auto-old"]);
  });

  it("quita el bloque ```json antes de parsear", async () => {
    streamTextMock.mockReturnValue({
      text: Promise.resolve(
        "```json\n" +
          extractionJson([
            { category: "proyecto", content: "Estoy aprendiendo a calcular vigas de concreto.", importance: 3, expiresInDays: null },
          ]) +
          "\n```",
      ),
    });
    const { supabase, writes } = fakeSupabase();

    await extractAndSaveMemories(fakeProvider, supabase, "user-1", "Un mensaje largo suficiente para extraer recuerdos.");

    expect(writes.filter((w) => w.op === "insert")).toHaveLength(1);
  });
});

describe("generateTitle", () => {
  beforeEach(() => {
    streamTextMock.mockReset();
  });

  const messages = [
    { id: "m1", role: "user", parts: [{ type: "text", text: "¿Cómo calculo una viga?" }] },
  ] as never;
  const reply = {
    id: "a1",
    role: "assistant",
    parts: [{ type: "text", text: "Con el momento flector." }],
  } as never;

  it("devuelve el título limpio", async () => {
    streamTextMock.mockReturnValue({ text: Promise.resolve("  Cálculo de vigas  ") });
    await expect(generateTitle(fakeProvider, messages, reply)).resolves.toBe("Cálculo de vigas");
  });

  it("devuelve vacío si el modelo no responde nada", async () => {
    streamTextMock.mockReturnValue({ text: Promise.resolve("   ") });
    await expect(generateTitle(fakeProvider, messages, reply)).resolves.toBe("");
  });

  it("recorta títulos largos a 80 caracteres", async () => {
    streamTextMock.mockReturnValue({ text: Promise.resolve("x".repeat(100)) });
    const title = await generateTitle(fakeProvider, messages, reply);
    expect(title).toHaveLength(80);
  });
});

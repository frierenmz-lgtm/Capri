import { afterEach, describe, expect, it, vi } from "vitest";
import { asSchema } from "ai";
import { createWebSearchTool, repairWebSearchToolCall, searchWeb } from "@/lib/web-search";

const KEY = "tvly-test-key";

function stubFetch(response: { ok: boolean; status: number; json: unknown }) {
  return vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: response.ok,
      status: response.status,
      json: async () => response.json,
    })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("searchWeb", () => {
  it("devuelve título, URL y fragmento recortados, como mucho cinco resultados", async () => {
    stubFetch({
      ok: true,
      status: 200,
      json: {
        results: Array.from({ length: 7 }, (_, i) => ({
          title: `Noticia ${i}`,
          url: `https://ejemplo.com/${i}`,
          content: "x".repeat(800),
        })),
      },
    });
    const out = await searchWeb("clima hoy", KEY);
    expect("results" in out && out.results.length).toBe(5);
    if (!("results" in out)) return;
    expect(out.results[0]).toEqual({ title: "Noticia 0", url: "https://ejemplo.com/0", snippet: "x".repeat(500) });
  });

  it("descarta resultados sin URL http", async () => {
    stubFetch({
      ok: true,
      status: 200,
      json: { results: [{ title: "Raro", url: "ftp://ejemplo.com", content: "nada" }] },
    });
    const out = await searchWeb("algo", KEY);
    expect(out).toEqual({ results: [] });
  });

  it("no lanza cuando título o contenido no son texto: usa la URL o vacío", async () => {
    stubFetch({
      ok: true,
      status: 200,
      json: {
        results: [
          { title: 123, url: "https://ejemplo.com/a", content: 456 },
          { title: "Válido", url: "https://ejemplo.com/b", content: "sí" },
        ],
      },
    });
    expect(await searchWeb("algo", KEY)).toEqual({
      results: [
        { title: "https://ejemplo.com/a", url: "https://ejemplo.com/a", snippet: "" },
        { title: "Válido", url: "https://ejemplo.com/b", snippet: "sí" },
      ],
    });
  });

  it("avisa cuando no hay clave configurada", async () => {
    const out = await searchWeb("algo", undefined);
    expect(out).toEqual({ error: "La búsqueda web no está configurada todavía." });
  });

  it("avisa cuando la consulta está vacía", async () => {
    const out = await searchWeb("   ", KEY);
    expect(out).toEqual({ error: "La búsqueda está vacía." });
  });

  it("traduce 401 y 429 a mensajes claros", async () => {
    stubFetch({ ok: false, status: 401, json: {} });
    expect(await searchWeb("algo", KEY)).toEqual({ error: "La clave de búsqueda no es válida." });
    stubFetch({ ok: false, status: 429, json: {} });
    expect(await searchWeb("algo", KEY)).toEqual({ error: "Se alcanzó el límite de búsquedas. Inténtalo más tarde." });
  });

  it("no lanza cuando la red falla", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("red caída");
    }));
    const out = await searchWeb("algo", KEY);
    expect(out).toEqual({ error: "No se pudo conectar con el buscador. Inténtalo de nuevo." });
  });

  it("devuelve error cuando la respuesta no trae results válido", async () => {
    for (const json of [{}, { results: "no es un arreglo" }, null]) {
      stubFetch({ ok: true, status: 200, json });
      expect(await searchWeb("algo", KEY)).toEqual({
        error: "El buscador devolvió una respuesta inválida. Inténtalo de nuevo.",
      });
    }
  });

  it("devuelve error cuando la respuesta no es JSON válido", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new Error("json roto");
        },
      })),
    );
    const out = await searchWeb("algo", KEY);
    expect(out).toEqual({ error: "El buscador devolvió una respuesta inválida. Inténtalo de nuevo." });
  });
});

describe("repairWebSearchToolCall", () => {
  const call = (input: string, toolName = "web_search"): Parameters<typeof repairWebSearchToolCall>[0] => ({
    type: "tool-call",
    toolCallId: "call-1",
    toolName,
    input,
  });

  it("usa el mensaje del usuario cuando falta query", () => {
    const repaired = repairWebSearchToolCall(
      call(JSON.stringify({ cursor: "abc", id: "1" })),
      "¿Cuáles son las noticias de hoy en México?",
    );
    expect(repaired).toEqual({
      type: "tool-call",
      toolCallId: "call-1",
      toolName: "web_search",
      input: JSON.stringify({ query: "¿Cuáles son las noticias de hoy en México?" }),
    });
  });

  it("conserva un query válido y quita los campos sobrantes", () => {
    const repaired = repairWebSearchToolCall(
      call(JSON.stringify({ query: "clima mañana", cursor: "abc", id: "1" })),
      "otra pregunta",
    );
    expect(repaired?.input).toBe(JSON.stringify({ query: "clima mañana" }));
  });

  it("recorta un query válido a 500 caracteres", () => {
    const repaired = repairWebSearchToolCall(
      call(JSON.stringify({ query: "x".repeat(600) })),
      "otra pregunta",
    );
    expect(JSON.parse(repaired?.input ?? "{}").query).toHaveLength(500);
  });

  it("no repara llamadas de otra herramienta", () => {
    expect(
      repairWebSearchToolCall(call(JSON.stringify({}), "recordatorio"), "pregunta"),
    ).toBeNull();
  });

  it("no repara una entrada que no es JSON", () => {
    expect(repairWebSearchToolCall(call("no-json"), "pregunta")).toBeNull();
  });

  it("no repara cuando tampoco hay mensaje de respaldo", () => {
    expect(repairWebSearchToolCall(call(JSON.stringify({ cursor: "abc" })), "   ")).toBeNull();
  });
});

describe("createWebSearchTool", () => {
  it("expone una herramienta web_search que ejecuta la búsqueda", async () => {
    stubFetch({
      ok: true,
      status: 200,
      json: { results: [{ title: "T", url: "https://ejemplo.com", content: "c" }] },
    });
    const tool = createWebSearchTool(KEY) as unknown as {
      description: string;
      execute: (input: { query: string }) => Promise<unknown>;
    };
    expect(tool.description).toContain("web");
    expect(await tool.execute({ query: "algo" })).toEqual({
      results: [{ title: "T", url: "https://ejemplo.com", snippet: "c" }],
    });
  });

  it("dice cuándo buscar, cuándo no y cómo citar la fuente", () => {
    const tool = createWebSearchTool(KEY) as unknown as { description: string };
    expect(tool.description).toContain("información actual o que cambia con el tiempo");
    expect(tool.description).toContain("No busques para definiciones, fórmulas, cálculos");
    expect(tool.description).toContain("escribe la fuente (nombre del sitio y su URL) junto al dato");
    expect(tool.description).toContain("un solo parámetro, query, y ningún otro");
    expect(tool.description).toContain("una sola vez por pregunta");
  });

  it("el esquema acepta campos de más y no exige query", async () => {
    const tool = createWebSearchTool(KEY) as unknown as { inputSchema: unknown };
    const jsonSchema = await asSchema(tool.inputSchema as never).jsonSchema;
    expect(jsonSchema.additionalProperties).not.toBe(false);
    expect(jsonSchema.required ?? []).not.toContain("query");
  });

  it("busca con el mensaje del usuario cuando la llamada no trae query", async () => {
    const fetchMock = vi.fn(async (_url: string, init: { body: string }) => ({
      ok: true,
      status: 200,
      json: async () => ({ results: [{ title: "T", url: "https://ejemplo.com", content: "c" }] }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const tool = createWebSearchTool(KEY, "¿Cuáles son las noticias de hoy en México?") as unknown as {
      execute: (input: Record<string, unknown>) => Promise<unknown>;
    };
    expect(await tool.execute({ cursor: "abc", id: "1" })).toEqual({
      results: [{ title: "T", url: "https://ejemplo.com", snippet: "c" }],
    });
    const firstCall = fetchMock.mock.calls[0];
    expect(firstCall).toBeDefined();
    expect(JSON.parse(firstCall![1].body).query).toBe("¿Cuáles son las noticias de hoy en México?");
  });

  it("devuelve error cuando no hay query ni mensaje de respaldo", async () => {
    const tool = createWebSearchTool(KEY) as unknown as {
      execute: (input: Record<string, unknown>) => Promise<unknown>;
    };
    expect(await tool.execute({})).toEqual({ error: "La búsqueda necesita una pregunta." });
  });
});

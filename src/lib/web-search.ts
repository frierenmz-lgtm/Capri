import { tool } from "ai";
import { z } from "zod";

/**
 * Web search for Capri, backed by Tavily (free Researcher plan: 1,000 basic
 * searches a month, no card). The model calls this tool when the question
 * needs current information; the UI already shows a "Buscando en la web…"
 * indicator for the `tool-web_search` part and renders `source-url` parts
 * as Fuentes chips.
 */

export const WEB_SEARCH_TOOL_NAME = "web_search";
const TAVILY_URL = "https://api.tavily.com/search";
const MAX_RESULTS = 5;
const MAX_SNIPPET_CHARS = 500;
const SEARCH_TIMEOUT_MS = 15_000;

export type WebSearchResult = { title: string; url: string; snippet: string };
export type WebSearchOutput = { results: WebSearchResult[] } | { error: string };

type TavilyResponse = {
  results?: Array<{ title?: string; url?: string; content?: string }>;
};

/** One Tavily search. Returns an error object instead of throwing, so the model can answer gracefully. */
export async function searchWeb(query: string, apiKey: string | undefined): Promise<WebSearchOutput> {
  const q = query.trim();
  if (!q) return { error: "La búsqueda está vacía." };
  if (!apiKey) return { error: "La búsqueda web no está configurada todavía." };
  let res: Response;
  try {
    res = await fetch(TAVILY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        query: q,
        search_depth: "basic",
        max_results: MAX_RESULTS,
        include_answer: false,
      }),
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
  } catch {
    return { error: "No se pudo conectar con el buscador. Inténtalo de nuevo." };
  }
  if (!res.ok) {
    if (res.status === 401) return { error: "La clave de búsqueda no es válida." };
    if (res.status === 429) return { error: "Se alcanzó el límite de búsquedas. Inténtalo más tarde." };
    return { error: `La búsqueda falló (código ${res.status}). Inténtalo de nuevo.` };
  }
  let data: TavilyResponse;
  try {
    const payload: unknown = await res.json();
    if (!payload || typeof payload !== "object" || !Array.isArray((payload as TavilyResponse).results)) {
      return {
        error: "El buscador devolvió una respuesta inválida. Inténtalo de nuevo.",
      };
    }
    data = payload as TavilyResponse;
  } catch {
    return {
      error: "El buscador devolvió una respuesta inválida. Inténtalo de nuevo.",
    };
  }
  const results = (data.results ?? [])
    .filter((r) => typeof r.url === "string" && r.url.startsWith("http"))
    .slice(0, MAX_RESULTS)
    .map((r) => ({
      // Title and content come from the upstream payload, so a non-string
      // value must not reach .trim(): it falls back to the URL or nothing.
      title: (typeof r.title === "string" ? r.title : (r.url ?? "")).trim().slice(0, 200),
      url: r.url as string,
      snippet: (typeof r.content === "string" ? r.content : "").trim().slice(0, MAX_SNIPPET_CHARS),
    }));
  return { results };
}

export type WebSearchToolCall = {
  type: "tool-call";
  toolCallId: string;
  toolName: string;
  /** JSON-encoded tool input. */
  input: string;
};

/**
 * Repairs a malformed `web_search` tool call from the model: gpt-oss-120b
 * sometimes omits `query` and adds stray fields (`cursor`, `id`). This only
 * covers validation inside the SDK: Groq also validates the call against the
 * tool schema on its side, so the schema itself is lenient (see
 * `createWebSearchTool`) and this repair is a second line of defense.
 * Returns null when the call is for another tool or cannot be parsed.
 */
export function repairWebSearchToolCall(
  toolCall: WebSearchToolCall,
  fallbackQuery: string,
): WebSearchToolCall | null {
  if (toolCall.toolName !== WEB_SEARCH_TOOL_NAME) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(toolCall.input);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const query = (parsed as { query?: unknown }).query;
  const fixed =
    typeof query === "string" && query.trim()
      ? query.trim().slice(0, 500)
      : fallbackQuery.trim().slice(0, 500);
  if (!fixed) return null;
  return { ...toolCall, input: JSON.stringify({ query: fixed }) };
}

/**
 * The `web_search` tool for `streamText`. The name must stay `web_search`: the chat UI keys its searching indicator on the `tool-web_search` part.
 *
 * The schema is deliberately lenient: gpt-oss-120b sometimes calls the tool
 * without `query` and with stray fields (`cursor`, `id`), and Groq validates
 * the call against this schema on its side — a strict schema makes Groq
 * reject the call with a 400 and the turn ends with no reply. So `query` is
 * optional, extra fields pass through, and `execute` falls back to the
 * user's latest message when the call brings no usable query.
 */
export function createWebSearchTool(apiKey: string | undefined, fallbackQuery = "") {
  return tool({
    description:
      "Busca en la web cuando la pregunta necesite información actual o que cambia con el tiempo: noticias de hoy o de esta semana, precios actuales, clima, resultados deportivos recientes, estrenos, fechas y eventos próximos, o un dato que no sepas con seguridad. No busques para definiciones, fórmulas, cálculos, conceptos que no cambian, ni preguntas sobre el usuario, sus recuerdos o sus archivos. Usa la pregunta del usuario tal cual; si está en español, busca en español. Llama con un solo parámetro, query, y ningún otro. Usa esta herramienta una sola vez por pregunta: con los resultados de esa única búsqueda responde y cita la fuente, no vuelvas a buscar. Cuando respondas con un dato de la búsqueda, escribe la fuente (nombre del sitio y su URL) junto al dato.",
    inputSchema: z
      .object({
        query: z.string().min(2).max(500).optional().describe("La pregunta o tema a buscar en la web."),
      })
      .passthrough(),
    execute: async (input) => {
      const query = (input.query ?? "").trim() || fallbackQuery.trim().slice(0, 500);
      if (!query) return { error: "La búsqueda necesita una pregunta." };
      return searchWeb(query, apiKey);
    },
  });
}

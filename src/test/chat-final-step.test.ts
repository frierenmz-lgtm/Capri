import { afterEach, describe, expect, it, vi } from "vitest";
import { stepCountIs, streamText, type ModelMessage } from "ai";
import {
  createChatPrepareStep,
  flattenToolMessages,
  searchResultsToText,
} from "@/lib/chat.server";
import { createWebSearchTool, WEB_SEARCH_TOOL_NAME } from "@/lib/web-search";

/**
 * Regression test for the news question ending with no reply: the model spent
 * all 3 steps searching (3 tool calls, no text) because nothing forced a final
 * text step. Runs the real streamText with a stub model that always wants to
 * search, like gpt-oss-120b did on that question.
 */

function textStream(text: string) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue({ type: "text-start", id: "text-1" });
      controller.enqueue({ type: "text-delta", id: "text-1", delta: text });
      controller.enqueue({ type: "text-end", id: "text-1" });
      controller.enqueue({
        type: "finish",
        finishReason: { unified: "stop", raw: "stop" },
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      controller.close();
    },
  });
}

function toolCallStream(toolCallId: string) {
  // The SDK's V4 transform expects one complete `tool-call` part (the
  // provider assembles the incremental deltas) and a finish reason object,
  // not the string form: with a string, `.unified` is undefined and the
  // step ends after the first call with no tool executed.
  return new ReadableStream({
    start(controller) {
      controller.enqueue({
        type: "tool-call",
        toolCallId,
        toolName: WEB_SEARCH_TOOL_NAME,
        input: JSON.stringify({ query: "noticias México" }),
      });
      controller.enqueue({
        type: "finish",
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      controller.close();
    },
  });
}

/** True when the prompt still shows the model any trace of the search tool:
 * a tool message, a tool call in an assistant message, or the search
 * guidance in the system message. gpt-oss-120b on Groq tries to call the
 * tool again when any of those is present, even if the request carries no
 * tools — and Groq rejects that with a 400. */
function promptShowsSearchTool(prompt: unknown): boolean {
  if (!Array.isArray(prompt)) return false;
  return prompt.some((message) => {
    if (!message || typeof message !== "object") return false;
    const m = message as { role?: unknown; content?: unknown };
    if (m.role === "tool") return true;
    if (m.role === "system" && typeof m.content === "string")
      return m.content.includes("Puedes buscar en la web");
    if (m.role === "assistant" && Array.isArray(m.content))
      return m.content.some(
        (part) =>
          part && typeof part === "object" && (part as { type?: unknown }).type === "tool-call",
      );
    return false;
  });
}

/** Stub model that mimics gpt-oss-120b on Groq faithfully: it calls the tool
 * whenever the tool is available, and also whenever the prompt still shows
 * any trace of the tool (previous tool calls or the search guidance) — even
 * with no tools in the request. It answers with text only when the request
 * carries no tools AND no trace of the tool remains. */
function searchingModel(state: {
  calls: number;
  choices: unknown[];
  tools: unknown[];
  prompts: unknown[];
}) {
  const model = {
    specificationVersion: "v4",
    provider: "test",
    modelId: "test-model",
    doGenerate: async () => {
      throw new Error("doGenerate no usado");
    },
    doStream: async (options: {
      toolChoice?: { type: string };
      tools?: unknown[];
      prompt?: unknown;
      system?: unknown;
    }) => {
      state.calls++;
      state.choices.push(options.toolChoice);
      state.tools.push(options.tools);
      state.prompts.push(options.prompt);
      const wantsSearch =
        (options.tools?.length ?? 0) > 0 ||
        promptShowsSearchTool(options.prompt) ||
        promptShowsSearchTool(
          typeof options.system === "string" ? [{ role: "system", content: options.system }] : [],
        );
      const stream = wantsSearch
        ? toolCallStream(`call-${state.calls}`)
        : textStream("Estas son las noticias de hoy en México.");
      return {
        stream,
        rawCall: { rawPrompt: null, rawSettings: {} },
        rawResponse: { headers: {} },
        request: {},
        response: { id: "resp-1", timestamp: new Date(), modelId: "test-model" },
        warnings: [],
      };
    },
  };
  return model as unknown as Parameters<typeof streamText>[0]["model"];
}

function stubTavily() {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      results: Array.from({ length: 5 }, (_, i) => ({
        title: `Noticia ${i + 1}`,
        url: `https://ejemplo.com/${i + 1}`,
        content: `Resumen ${i + 1}`,
      })),
    }),
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const SEARCH_INSTRUCTIONS =
  "Eres Capri, un asistente breve, cálido y útil. Puedes buscar en la web: hazlo cuando la pregunta necesite información actual.";
const NO_SEARCH_INSTRUCTIONS =
  "Eres Capri, un asistente breve, cálido y útil. Responde ahora con la información disponible. Cita la fuente (nombre del sitio y su URL) junto a cada dato que uses de los resultados.";

function newState() {
  return { calls: 0, choices: [] as unknown[], tools: [] as unknown[], prompts: [] as unknown[] };
}

function streamOptions(state: ReturnType<typeof newState>, prepareStep?: unknown) {
  return {
    model: searchingModel(state),
    prompt: "¿Cuáles son las noticias más importantes de hoy en México?",
    instructions: SEARCH_INSTRUCTIONS,
    tools: {
      [WEB_SEARCH_TOOL_NAME]: createWebSearchTool(
        "tvly-test-key",
        "¿Cuáles son las noticias más importantes de hoy en México?",
      ),
    },
    stopWhen: stepCountIs(3),
    ...(prepareStep ? { prepareStep: prepareStep as never } : {}),
  };
}

describe("prepareStep fuerza el texto final", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("con createChatPrepareStep el modelo busca dos veces y luego responde con texto", async () => {
    const fetchMock = stubTavily();
    const state = newState();
    const result = streamText(
      streamOptions(state, createChatPrepareStep(true, NO_SEARCH_INSTRUCTIONS)),
    );
    await expect(result.text).resolves.toBe("Estas son las noticias de hoy en México.");
    expect(state.calls).toBe(3);
    expect(state.tools[0]).toHaveLength(1);
    // Con activeTools [] el SDK no pasa herramientas al modelo en el paso 3.
    expect(state.tools[2]).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // En el paso 3 ya no queda rastro de la herramienta: ni mensajes de
    // herramienta ni la guía de búsqueda en el sistema. La instrucción
    // final sí conserva la regla de citar la fuente.
    expect(promptShowsSearchTool(state.prompts[2])).toBe(false);
    expect(JSON.stringify(state.prompts[2])).toContain("Cita la fuente");
  });

  it("sin prepareStep el modelo gasta los 3 pasos buscando y no produce texto (el fallo original)", async () => {
    stubTavily();
    const state = newState();
    const result = streamText(streamOptions(state));
    await expect(result.text).resolves.toBe("");
    expect(state.calls).toBe(3);
  });

  it("forzar texto con toolChoice none no funciona: el modelo busca igual y el paso falla (lo visto en vivo)", async () => {
    stubTavily();
    const state = newState();
    const result = streamText({
      ...streamOptions(state),
      // El intento anterior: forzar texto con toolChoice "none" en el paso 3.
      prepareStep: async ({ stepNumber }: { stepNumber: number }) =>
        stepNumber >= 2 ? { toolChoice: "none" as const } : {},
    });
    // El modelo llama a la herramienta aunque toolChoice sea none; el SDK
    // convierte eso en error del stream y no hay texto (en producción el
    // streamRetries reintentó el paso 2 veces y falló igual).
    await expect(result.text).resolves.toBe("");
    await expect(result.finishReason).resolves.toBe("error");
    expect(state.calls).toBe(3);
  });

  it("quitar solo la herramienta no basta: con el historial de búsqueda el modelo intenta buscar y el paso falla", async () => {
    stubTavily();
    const state = newState();
    const result = streamText(streamOptions(state, createChatPrepareStep(true)));
    // Sin aplanar los mensajes ni quitar la guía de búsqueda, el modelo ve
    // las llamadas anteriores y vuelve a intentar buscar en el paso 3; como
    // el paso ya no trae la herramienta, el turno termina sin texto (en el
    // stub el SDK registra la llamada desconocida; en vivo Groq la rechaza
    // con un 400 y el finishReason es "error" — en ambos casos no hay texto).
    await expect(result.text).resolves.toBe("");
    expect(state.calls).toBe(3);
  });

  it("createChatPrepareStep no quita la herramienta cuando no hay búsqueda", async () => {
    const prepareStep = createChatPrepareStep(false, NO_SEARCH_INSTRUCTIONS);
    await expect(prepareStep({ stepNumber: 2, messages: [] } as never)).resolves.toEqual({});
    await expect(prepareStep({ stepNumber: 0, messages: [] } as never)).resolves.toEqual({});
  });

  it("createChatPrepareStep deja buscar en los dos primeros pasos y quita todo rastro de la herramienta en el último", async () => {
    const prepareStep = createChatPrepareStep(true, NO_SEARCH_INSTRUCTIONS);
    await expect(prepareStep({ stepNumber: 0, messages: [] } as never)).resolves.toEqual({});
    await expect(prepareStep({ stepNumber: 1, messages: [] } as never)).resolves.toEqual({});
    const messages = [
      { role: "user", content: "¿Cuáles son las noticias de hoy?" },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c1", toolName: WEB_SEARCH_TOOL_NAME, input: {} }],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: WEB_SEARCH_TOOL_NAME,
            output: {
              type: "json",
              value: {
                results: [
                  { title: "Noticia 1", url: "https://ejemplo.com/1", snippet: "Resumen 1" },
                ],
              },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];
    await expect(prepareStep({ stepNumber: 2, messages } as never)).resolves.toEqual({
      activeTools: [],
      instructions: NO_SEARCH_INSTRUCTIONS,
      messages: [
        { role: "user", content: "¿Cuáles son las noticias de hoy?" },
        {
          role: "user",
          content:
            "Resultados de la búsqueda web:\n- Noticia 1 (https://ejemplo.com/1): Resumen 1",
        },
      ],
    });
  });
});

describe("flattenToolMessages", () => {
  it("convierte los resultados de búsqueda en texto y quita las llamadas a la herramienta", () => {
    const messages = [
      { role: "user", content: "¿Qué hay de nuevo?" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Busco eso. " },
          { type: "tool-call", toolCallId: "c1", toolName: WEB_SEARCH_TOOL_NAME, input: {} },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: WEB_SEARCH_TOOL_NAME,
            output: {
              type: "json",
              value: {
                results: [{ title: "T", url: "https://ejemplo.com", snippet: "S" }],
              },
            },
          },
        ],
      },
    ] as unknown as ModelMessage[];
    expect(flattenToolMessages(messages)).toEqual([
      { role: "user", content: "¿Qué hay de nuevo?" },
      { role: "assistant", content: "Busco eso. " },
      {
        role: "user",
        content: "Resultados de la búsqueda web:\n- T (https://ejemplo.com): S",
      },
    ]);
  });

  it("quita el mensaje del asistente cuando solo llamó a la herramienta", () => {
    const messages = [
      { role: "user", content: "¿Qué hay de nuevo?" },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c1", toolName: WEB_SEARCH_TOOL_NAME, input: {} }],
      },
    ] as unknown as ModelMessage[];
    expect(flattenToolMessages(messages)).toEqual([
      { role: "user", content: "¿Qué hay de nuevo?" },
    ]);
  });

  it("deja intactos los mensajes sin herramientas", () => {
    const messages = [
      { role: "user", content: "Hola" },
      { role: "assistant", content: "Hola, ¿en qué te ayudo?" },
    ] as unknown as ModelMessage[];
    expect(flattenToolMessages(messages)).toEqual(messages);
  });
});

describe("searchResultsToText", () => {
  it("formatea título, URL y resumen de cada resultado", () => {
    expect(
      searchResultsToText({
        type: "json",
        value: {
          results: [
            { title: "T1", url: "https://a.com", snippet: "S1" },
            { title: "T2", url: "https://b.com", content: "S2" },
          ],
        },
      }),
    ).toBe("Resultados de la búsqueda web:\n- T1 (https://a.com): S1\n- T2 (https://b.com): S2");
  });

  it("acepta el objeto de resultado sin envolver", () => {
    expect(
      searchResultsToText({ results: [{ title: "T", url: "https://a.com", snippet: "S" }] }),
    ).toBe("Resultados de la búsqueda web:\n- T (https://a.com): S");
  });

  it("informa cuando la búsqueda devolvió un error o nada", () => {
    expect(searchResultsToText({ type: "json", value: { error: "Sin conexión" } })).toBe(
      "La búsqueda web devolvió un error: Sin conexión",
    );
    expect(searchResultsToText({ type: "json", value: { results: [] } })).toBe(
      "La búsqueda web no devolvió resultados.",
    );
    expect(searchResultsToText(null)).toBe("La búsqueda web no devolvió resultados.");
  });
});

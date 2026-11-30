import { afterEach, describe, expect, it, vi } from "vitest";
import { stepCountIs, streamText } from "ai";
import { createChatPrepareStep } from "@/lib/chat.server";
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

/** Stub model: searches on every step while the tool is available — like
 * gpt-oss-120b on Groq, it calls the tool even when toolChoice is "none",
 * and answers with text only when the request carries no tools at all. */
function searchingModel(state: { calls: number; choices: unknown[]; tools: unknown[] }) {
  const model = {
    specificationVersion: "v4",
    provider: "test",
    modelId: "test-model",
    doGenerate: async () => {
      throw new Error("doGenerate no usado");
    },
    doStream: async (options: { toolChoice?: { type: string }; tools?: unknown[] }) => {
      state.calls++;
      state.choices.push(options.toolChoice);
      state.tools.push(options.tools);
      const stream =
        !options.tools?.length
          ? textStream("Estas son las noticias de hoy en México.")
          : toolCallStream(`call-${state.calls}`);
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

describe("prepareStep fuerza el texto final", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("con createChatPrepareStep el modelo busca dos veces y luego responde con texto", async () => {
    const fetchMock = stubTavily();
    const state = { calls: 0, choices: [] as unknown[], tools: [] as unknown[] };
    const result = streamText({
      model: searchingModel(state),
      prompt: "¿Cuáles son las noticias más importantes de hoy en México?",
      tools: {
        [WEB_SEARCH_TOOL_NAME]: createWebSearchTool(
          "tvly-test-key",
          "¿Cuáles son las noticias más importantes de hoy en México?",
        ),
      },
      stopWhen: stepCountIs(3),
      prepareStep: createChatPrepareStep(true),
    });
    await expect(result.text).resolves.toBe("Estas son las noticias de hoy en México.");
    expect(state.calls).toBe(3);
    expect(state.tools[0]).toHaveLength(1);
    // Con activeTools [] el SDK no pasa herramientas al modelo en el paso 3.
    expect(state.tools[2]).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sin prepareStep el modelo gasta los 3 pasos buscando y no produce texto (el fallo original)", async () => {
    stubTavily();
    const state = { calls: 0, choices: [] as unknown[], tools: [] as unknown[] };
    const result = streamText({
      model: searchingModel(state),
      prompt: "¿Cuáles son las noticias más importantes de hoy en México?",
      tools: {
        [WEB_SEARCH_TOOL_NAME]: createWebSearchTool(
          "tvly-test-key",
          "¿Cuáles son las noticias más importantes de hoy en México?",
        ),
      },
      stopWhen: stepCountIs(3),
    });
    await expect(result.text).resolves.toBe("");
    expect(state.calls).toBe(3);
  });

  it("forzar texto con toolChoice none no funciona: el modelo busca igual y el paso falla (lo visto en vivo)", async () => {
    stubTavily();
    const state = { calls: 0, choices: [] as unknown[], tools: [] as unknown[] };
    const result = streamText({
      model: searchingModel(state),
      prompt: "¿Cuáles son las noticias más importantes de hoy en México?",
      tools: {
        [WEB_SEARCH_TOOL_NAME]: createWebSearchTool(
          "tvly-test-key",
          "¿Cuáles son las noticias más importantes de hoy en México?",
        ),
      },
      stopWhen: stepCountIs(3),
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

  it("createChatPrepareStep no quita la herramienta cuando no hay búsqueda", async () => {
    const prepareStep = createChatPrepareStep(false);
    await expect(prepareStep({ stepNumber: 2 } as never)).resolves.toEqual({});
    await expect(prepareStep({ stepNumber: 0 } as never)).resolves.toEqual({});
  });

  it("createChatPrepareStep deja buscar en los dos primeros pasos y quita la herramienta en el último", async () => {
    const prepareStep = createChatPrepareStep(true);
    await expect(prepareStep({ stepNumber: 0 } as never)).resolves.toEqual({});
    await expect(prepareStep({ stepNumber: 1 } as never)).resolves.toEqual({});
    await expect(prepareStep({ stepNumber: 2 } as never)).resolves.toEqual({
      activeTools: [],
    });
  });
});

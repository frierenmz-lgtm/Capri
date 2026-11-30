import { afterEach, describe, expect, it, vi } from "vitest";
import { APICallError, streamText } from "ai";
import { fetchWithRetry, isRetryableStatus } from "@/lib/retry";

describe("isRetryableStatus", () => {
  it("marca 408/409/429/5xx como reintentables", () => {
    for (const status of [408, 409, 429, 500, 502, 503, 504]) {
      expect(isRetryableStatus(status)).toBe(true);
    }
  });

  it("no marca otros 4xx ni éxitos como reintentables", () => {
    for (const status of [200, 400, 401, 403, 404, 422]) {
      expect(isRetryableStatus(status)).toBe(false);
    }
  });
});

function stubResponse(status: number, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    json: async () => ({}),
    text: async () => "",
    arrayBuffer: async () => new ArrayBuffer(0),
  } as unknown as Response;
}

describe("fetchWithRetry", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reintenta un 429 y devuelve la segunda respuesta", async () => {
    const fetchMock = vi.fn();
    fetchMock
      .mockResolvedValueOnce(stubResponse(429))
      .mockResolvedValueOnce(stubResponse(200));
    vi.stubGlobal("fetch", fetchMock);
    const delays: number[] = [];

    const res = await fetchWithRetry("https://api.groq.com/test", undefined, {
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([500]);
  });

  it("agota los reintentos y devuelve la última respuesta", async () => {
    const fetchMock = vi.fn(async () => stubResponse(500));
    vi.stubGlobal("fetch", fetchMock);
    const delays: number[] = [];

    const res = await fetchWithRetry("https://api.groq.com/test", undefined, {
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    expect(res.status).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([500, 1000]);
  });

  it("no reintenta un 400", async () => {
    const fetchMock = vi.fn(async () => stubResponse(400));
    vi.stubGlobal("fetch", fetchMock);
    const delays: number[] = [];

    const res = await fetchWithRetry("https://api.groq.com/test", undefined, {
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    expect(res.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
  });

  it("reintenta un error de red y luego responde", async () => {
    const fetchMock = vi.fn();
    fetchMock.mockRejectedValueOnce(new Error("red caída"));
    fetchMock.mockResolvedValueOnce(stubResponse(200));
    vi.stubGlobal("fetch", fetchMock);
    const delays: number[] = [];

    const res = await fetchWithRetry("https://api.groq.com/test", undefined, {
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([500]);
  });

  it("no reintenta un aborto", async () => {
    const fetchMock = vi.fn(async () => {
      throw new DOMException("The operation was aborted.", "AbortError");
    });
    vi.stubGlobal("fetch", fetchMock);
    const delays: number[] = [];

    await expect(
      fetchWithRetry("https://api.groq.com/test", undefined, {
        sleep: async (ms) => {
          delays.push(ms);
        },
      }),
    ).rejects.toThrow("aborted");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
  });

  it("no llama a fetch si la señal ya abortó", async () => {
    const fetchMock = vi.fn(async () => stubResponse(200));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    controller.abort();

    await expect(
      fetchWithRetry("https://api.groq.com/test", undefined, { signal: controller.signal }),
    ).rejects.toThrow("aborted");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("respeta el encabezado Retry-After", async () => {
    const fetchMock = vi.fn();
    fetchMock
      .mockResolvedValueOnce(stubResponse(429, { "retry-after": "2" }))
      .mockResolvedValueOnce(stubResponse(200));
    vi.stubGlobal("fetch", fetchMock);
    const delays: number[] = [];

    const res = await fetchWithRetry("https://api.groq.com/test", undefined, {
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    expect(res.status).toBe(200);
    expect(delays).toEqual([2000]);
  });
});

function textStream(text: string) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue({ type: "text-start", id: "text-1" });
      controller.enqueue({ type: "text-delta", id: "text-1", delta: text });
      controller.enqueue({ type: "text-end", id: "text-1" });
      controller.enqueue({
        type: "finish",
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      controller.close();
    },
  });
}

/** A stub model whose doStream throws the queued errors, then streams text. */
function flakyModel(failures: Error[]) {
  const state = { calls: 0 };
  const model = {
    specificationVersion: "v4",
    provider: "test",
    modelId: "test-model",
    doGenerate: async () => {
      throw new Error("doGenerate no usado");
    },
    doStream: async () => {
      state.calls++;
      const failure = failures[state.calls - 1];
      if (failure) throw failure;
      return {
        stream: textStream("hola"),
        rawCall: { rawPrompt: null, rawSettings: {} },
        rawResponse: { headers: {} },
        request: {},
        response: { id: "resp-1", timestamp: new Date(), modelId: "test-model" },
        warnings: [],
      };
    },
  };
  return {
    model: model as unknown as Parameters<typeof streamText>[0]["model"],
    state,
  };
}

describe("reintentos del SDK en streamText", () => {
  it("reintenta un 429 en la llamada inicial y responde (usa el maxRetries por defecto del SDK)", async () => {
    const { model, state } = flakyModel([
      new APICallError({
        message: "rate limited",
        url: "https://api.groq.com/test",
        requestBodyValues: {},
        statusCode: 429,
      }),
    ]);
    // El backoff del SDK espera ~2 s reales antes del reintento.
    const result = streamText({ model, prompt: "hola" });
    await expect(result.text).resolves.toBe("hola");
    expect(state.calls).toBe(2);
  });

  it("no reintenta un 400", async () => {
    const { model, state } = flakyModel([
      new APICallError({
        message: "bad request",
        url: "https://api.groq.com/test",
        requestBodyValues: {},
        statusCode: 400,
      }),
    ]);
    const result = streamText({ model, prompt: "hola" });
    // El error del proveedor llega por el stream; sin texto producido,
    // result.text rechaza con el error genérico del SDK.
    await expect(result.text).rejects.toThrow("No output generated");
    expect(state.calls).toBe(1);
  });
});

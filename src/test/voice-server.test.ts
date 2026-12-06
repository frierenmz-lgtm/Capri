import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserClient } from "@/lib/auth-request.server";
import { MAX_TRANSCRIPT_CHARS } from "@/lib/voice-limits";

const authenticateMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth-request.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-request.server")>()),
  authenticate: authenticateMock,
}));

import {
  handleSpeech,
  handleTranscribe,
  parseTranscriptionResponse,
  transcribeAudio,
  wavToPcm24k,
} from "@/lib/voice.server";

/** Minimal WAV: RIFF header, fmt chunk, data chunk with 16-bit samples. */
function buildWav(opts: {
  channels?: number;
  bits?: number;
  sampleRate?: number;
  fmtSize?: number;
  samples?: number[];
} = {}) {
  const channels = opts.channels ?? 1;
  const bits = opts.bits ?? 16;
  const sampleRate = opts.sampleRate ?? 24000;
  const fmtSize = opts.fmtSize ?? 16;
  const samples = opts.samples ?? [0, 1000, -1000, 2000];
  const dataBytes = samples.length * 2;
  const total = 12 + 8 + fmtSize + 8 + dataBytes;
  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const writeText = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[offset + i] = s.charCodeAt(i);
  };
  writeText(0, "RIFF");
  view.setUint32(4, total - 8, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, fmtSize, true);
  if (fmtSize >= 16) {
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * (bits / 8), true);
    view.setUint16(32, channels * (bits / 8), true);
    view.setUint16(34, bits, true);
  }
  const dataOffset = 20 + fmtSize;
  writeText(dataOffset, "data");
  view.setUint32(dataOffset + 4, dataBytes, true);
  const dataStart = dataOffset + 8;
  samples.forEach((s, i) => view.setInt16(dataStart + i * 2, s, true));
  return new Uint8Array(buf);
}

function audioFile() {
  return new File([new Uint8Array(2048)], "audio.webm", { type: "audio/webm" });
}

function speechRequest(text = "hola") {
  return new Request("http://localhost/api/speech", {
    method: "POST",
    headers: {
      authorization: "Bearer test",
      "content-type": "application/json",
    },
    body: JSON.stringify({ text }),
  });
}

function stubGroq(response: {
  ok: boolean;
  status: number;
  json?: unknown;
  jsonThrows?: boolean;
  arrayBuffer?: ArrayBuffer;
  text?: string;
}) {
  return vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: response.ok,
      status: response.status,
      json: async () => {
        if (response.jsonThrows) throw new Error("json roto");
        return response.json;
      },
      text: async () => response.text ?? "",
      arrayBuffer: async () => response.arrayBuffer ?? new ArrayBuffer(0),
    })),
  );
}

describe("parseTranscriptionResponse", () => {
  it("acepta un texto válido y lo recorta", () => {
    expect(parseTranscriptionResponse({ text: "  hola  " })).toBe("hola");
    expect(parseTranscriptionResponse({ text: "hola", extra: 1 })).toBe("hola");
  });

  it("rechaza cargas sin texto válido", () => {
    for (const payload of [null, undefined, "hola", 123, {}, { text: 123 }, { text: ["hola"] }, { text: "" }, { text: "   " }]) {
      expect(parseTranscriptionResponse(payload)).toBeNull();
    }
  });

  it("rechaza transcripciones más largas que el tope", () => {
    expect(parseTranscriptionResponse({ text: "x".repeat(MAX_TRANSCRIPT_CHARS + 1) })).toBeNull();
    expect(parseTranscriptionResponse({ text: "x".repeat(MAX_TRANSCRIPT_CHARS) })).toBe(
      "x".repeat(MAX_TRANSCRIPT_CHARS),
    );
  });
});

describe("wavToPcm24k", () => {
  it("devuelve las muestras de un WAV PCM16 mono a 24 kHz", () => {
    expect(Array.from(wavToPcm24k(buildWav()) ?? [])).toEqual([0, 1000, -1000, 2000]);
  });

  it("remuestrea a 24 kHz cuando el archivo usa otra frecuencia", () => {
    const pcm = wavToPcm24k(buildWav({ sampleRate: 12000, samples: [0, 1000] }));
    expect(pcm?.length).toBe(4);
    expect(pcm?.[0]).toBe(0);
  });

  it("rechaza lo que no es PCM16 mono", () => {
    expect(wavToPcm24k(buildWav({ channels: 2 }))).toBeNull();
    expect(wavToPcm24k(buildWav({ bits: 8 }))).toBeNull();
    expect(wavToPcm24k(new Uint8Array([1, 2, 3]))).toBeNull();
    const notWav = buildWav();
    notWav[0] = "X".charCodeAt(0);
    expect(wavToPcm24k(notWav)).toBeNull();
  });

  it("rechaza un fmt chunk más corto que 16 bytes en vez de lanzar", () => {
    expect(wavToPcm24k(buildWav({ fmtSize: 10 }))).toBeNull();
  });

  it("rechaza datos truncados", () => {
    const wav = buildWav();
    expect(wavToPcm24k(wav.subarray(0, wav.length - 2))).toBeNull();
  });
});

describe("transcribeAudio", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("devuelve el texto cuando Whisper responde bien", async () => {
    stubGroq({ ok: true, status: 200, json: { text: "  hola  " } });
    await expect(transcribeAudio("groq-test-key", audioFile())).resolves.toEqual({
      text: "hola",
    });
  });

  it("devuelve error de respuesta inválida si el texto no es string", async () => {
    stubGroq({ ok: true, status: 200, json: { text: 123 } });
    await expect(transcribeAudio("groq-test-key", audioFile())).resolves.toEqual({
      error: "La transcripción devolvió una respuesta inválida. Inténtalo de nuevo.",
    });
  });

  it("devuelve error de respuesta inválida si no hay texto o el JSON es inválido", async () => {
    stubGroq({ ok: true, status: 200, json: {} });
    await expect(transcribeAudio("groq-test-key", audioFile())).resolves.toEqual({
      error: "La transcripción devolvió una respuesta inválida. Inténtalo de nuevo.",
    });
    stubGroq({ ok: true, status: 200, jsonThrows: true });
    await expect(transcribeAudio("groq-test-key", audioFile())).resolves.toEqual({
      error: "La transcripción devolvió una respuesta inválida. Inténtalo de nuevo.",
    });
  });

  it("devuelve error si Groq falla o la red cae", async () => {
    stubGroq({ ok: false, status: 500, text: "error" });
    await expect(transcribeAudio("groq-test-key", audioFile())).resolves.toEqual({
      error: "No se pudo transcribir el audio.",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("red caída");
      }),
    );
    await expect(transcribeAudio("groq-test-key", audioFile())).resolves.toEqual({
      error: "No se pudo transcribir el audio.",
    });
  });

  it("reintenta un 429 de Whisper y devuelve el texto", async () => {
    const fetchMock = vi.fn();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => "rate limited",
      arrayBuffer: async () => new ArrayBuffer(0),
    });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ text: "hola" }),
      text: async () => "",
      arrayBuffer: async () => new ArrayBuffer(0),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(transcribeAudio("groq-test-key", audioFile())).resolves.toEqual({
      text: "hola",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("no reintenta un 400 de Whisper", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 400,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => "bad request",
      arrayBuffer: async () => new ArrayBuffer(0),
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(transcribeAudio("groq-test-key", audioFile())).resolves.toEqual({
      error: "No se pudo transcribir el audio.",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("marca la cuota diaria cuando Whisper limita por RPD en todos los intentos", async () => {
    stubGroq({
      ok: false,
      status: 429,
      text: "Rate limit reached for model whisper-large-v3-turbo on requests per day (RPD): Limit 100, Used 100.",
    });
    await expect(transcribeAudio("groq-test-key", audioFile())).resolves.toEqual({
      error: "Se alcanzó el límite diario de Groq. Vuelve mañana.",
      rateLimited: true,
    });
  });

  it("marca la ráfaga cuando Whisper limita por RPM en todos los intentos", async () => {
    stubGroq({
      ok: false,
      status: 429,
      text: "Rate limit reached for model whisper-large-v3-turbo on requests per minute (RPM): Limit 10, Used 10.",
    });
    await expect(transcribeAudio("groq-test-key", audioFile())).resolves.toEqual({
      error: "Groq está recibiendo demasiadas solicitudes. Espera un momento e inténtalo de nuevo.",
      rateLimited: true,
    });
  });
});

describe("handleSpeech", () => {
  beforeEach(() => {
    authenticateMock.mockReset();
    authenticateMock.mockResolvedValue({ supabase: {}, userId: "user-1" });
    vi.stubEnv("GROQ_API_KEY", "groq-test-key");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("emite el audio como deltas SSE cuando Groq devuelve un WAV válido", async () => {
    const wav = buildWav();
    stubGroq({ ok: true, status: 200, arrayBuffer: wav.buffer as ArrayBuffer });
    const res = await handleSpeech(speechRequest());
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("speech.audio.delta");
    expect(body).toContain("speech.audio.done");
  });

  it("devuelve 502 si Groq devuelve un WAV malformado", async () => {
    const wav = buildWav({ fmtSize: 10 });
    stubGroq({ ok: true, status: 200, arrayBuffer: wav.buffer as ArrayBuffer });
    const res = await handleSpeech(speechRequest());
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("No se pudo generar el audio");
  });

  it("devuelve 502 si Groq falla", async () => {
    stubGroq({ ok: false, status: 500, text: "error" });
    const res = await handleSpeech(speechRequest());
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("No se pudo generar el audio");
  });
});

describe("límites de uso de voz", () => {
  function voiceUsageSupabase(voiceActions: number) {
    const maybeSingle = vi.fn(async () => ({
      data: { voice_actions: voiceActions },
      error: null,
    }));
    const rpc = vi.fn(async () => ({ error: null }));
    const from = vi.fn(() => ({
      select: () => ({ eq: () => ({ eq: () => ({ maybeSingle }) }) }),
    }));
    return { supabase: { from, rpc } as unknown as UserClient, rpc };
  }

  function transcribeRequest() {
    const form = new FormData();
    form.append("file", audioFile());
    return new Request("http://localhost/api/transcribe", {
      method: "POST",
      headers: { authorization: "Bearer test" },
      body: form,
    });
  }

  beforeEach(() => {
    authenticateMock.mockReset();
    vi.stubEnv("GROQ_API_KEY", "groq-test-key");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("devuelve 429 en lectura sin llamar a Groq al llegar a 20 acciones", async () => {
    const { supabase } = voiceUsageSupabase(20);
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await handleSpeech(speechRequest());
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("20") });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("devuelve 429 en transcripción sin llamar a Groq al llegar a 20 acciones", async () => {
    const { supabase } = voiceUsageSupabase(20);
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await handleTranscribe(transcribeRequest());
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("20") });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("devuelve 429 con aviso de cuota diaria si Groq limita la lectura por RPD", async () => {
    const { supabase } = voiceUsageSupabase(0);
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });
    stubGroq({
      ok: false,
      status: 429,
      text: "Rate limit reached for model canopylabs/orpheus-v1-english on requests per day (RPD): Limit 100, Used 100.",
    });
    const res = await handleSpeech(speechRequest());
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({
      error: "Se alcanzó el límite diario de Groq. Vuelve mañana.",
    });
  });

  it("devuelve 429 con aviso de espera si Groq limita la lectura por RPM", async () => {
    const { supabase } = voiceUsageSupabase(0);
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });
    stubGroq({
      ok: false,
      status: 429,
      text: "Rate limit reached for model canopylabs/orpheus-v1-english on requests per minute (RPM): Limit 10, Used 10.",
    });
    const res = await handleSpeech(speechRequest());
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({
      error: "Groq está recibiendo demasiadas solicitudes. Espera un momento e inténtalo de nuevo.",
    });
  });

  it("registra la acción de voz en usage_daily al leer un texto", async () => {
    const { supabase, rpc } = voiceUsageSupabase(0);
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });
    stubGroq({ ok: true, status: 200, arrayBuffer: buildWav().buffer as ArrayBuffer });
    const res = await handleSpeech(speechRequest());
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("increment_usage_daily", {
      p_day: expect.any(String),
      p_voice_actions: 1,
    });
  });
});

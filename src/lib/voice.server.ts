import { authenticate, json } from "./auth-request.server";
import { readBoundedBody } from "./bounded-body";
import { groqRateLimitMessage } from "./groq-limits";
import { fetchWithRetry } from "./retry";
import {
  ChatUsageLimitError,
  checkVoiceUsage,
  recordVoiceUsage,
} from "./usage-limits.server";
import {
  MAX_AUDIO_BYTES,
  MAX_SPEECH_CHARS,
  MAX_TRANSCRIPT_CHARS,
} from "./voice-limits";

const GROQ_API_BASE = "https://api.groq.com/openai/v1";
const SPEECH_MODEL = "canopylabs/orpheus-v1-english";
const SPEECH_VOICE = "troy";
const TRANSCRIBE_MODEL = "whisper-large-v3-turbo";
const MAX_SPEECH_REQUEST_BYTES = 64 * 1024;
const MAX_TRANSCRIBE_REQUEST_BYTES = MAX_AUDIO_BYTES + 64 * 1024;

const isAbort = (e: unknown) => (e as { name?: string })?.name === "AbortError";

function groqApiKey() {
  return process.env["GROQ_API_KEY"];
}

function sseResponse(stream: ReadableStream<Uint8Array>) {
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

function sseEvent(payload: unknown) {
  return new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`);
}

/**
 * Groq TTS answers with a WAV file. The client plays raw PCM16 mono at
 * 24 kHz, so parse the WAV header, keep the PCM data and resample to
 * 24 kHz when the file uses another rate. Accepts the WAV variants a
 * TTS service can return: PCM 8/16/24/32-bit and IEEE float 32-bit,
 * plain or WAVE_FORMAT_EXTENSIBLE, mono or stereo (stereo is downmixed
 * by averaging the channels). Returns null for anything else.
 */
export function wavToPcm24k(bytes: Uint8Array): Int16Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const textAt = (offset: number, length: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (bytes.length < 44 || textAt(0, 4) !== "RIFF" || textAt(8, 4) !== "WAVE") return null;
  let offset = 12;
  let format: number | null = null;
  let channels: number | null = null;
  let sampleRate: number | null = null;
  let bitsPerSample: number | null = null;
  let dataStart = -1;
  let dataLength = -1;
  while (offset + 8 <= bytes.length) {
    const id = textAt(offset, 4);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "data") {
      dataStart = body;
      // A streaming WAV writer does not know the total size up front and
      // writes 0xFFFFFFFF as the chunk size (Groq's Orpheus answers do
      // this); the real data is the rest of the file. Any other declared
      // size that runs past the buffer is truncated data, not a stream.
      dataLength = size === 0xffffffff ? bytes.length - body : size;
      if (body + dataLength > bytes.length) return null;
      break;
    }
    if (body + size > bytes.length) return null;
    if (id === "fmt ") {
      // The fields below are read up to body + 16, so a shorter fmt chunk is
      // malformed, not a WAV we can play.
      if (size < 16) return null;
      format = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bitsPerSample = view.getUint16(body + 14, true);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the subformat GUID's
      // first two bytes, at body + 24 (fmt size must be at least 40).
      if (format === 0xfffe) {
        if (size < 40) return null;
        format = view.getUint16(body + 24, true);
      }
    }
    offset = body + size + (size % 2);
  }
  if (!sampleRate || dataStart < 0 || (channels !== 1 && channels !== 2)) return null;
  const bytesPerSample = (bitsPerSample ?? 0) / 8;
  const isPcm = format === 1 && [1, 2, 3, 4].includes(bytesPerSample);
  const isFloat = format === 3 && bytesPerSample === 4;
  if (!isPcm && !isFloat) return null;
  const frameBytes = bytesPerSample * (channels ?? 1);
  const frames = Math.floor(dataLength / frameBytes);
  if (frames <= 0) return null;
  // Decode one frame (all channels) to a single int16 sample, averaging
  // stereo channels, then resample to 24 kHz.
  const decodeChannel = (at: number): number => {
    if (isFloat) {
      const s = Math.max(-1, Math.min(1, view.getFloat32(at, true)));
      return Math.round(s * (s < 0 ? 32768 : 32767));
    }
    switch (bytesPerSample) {
      case 1:
        return (view.getUint8(at) - 128) * 256;
      case 2:
        return view.getInt16(at, true);
      case 3: {
        let v = view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16);
        if (v & 0x800000) v -= 1 << 24;
        return Math.trunc(v / 256);
      }
      default:
        return Math.trunc(view.getInt32(at, true) / 65536);
    }
  };
  const pcm = new Int16Array(frames);
  for (let i = 0; i < frames; i++) {
    const base = dataStart + i * frameBytes;
    pcm[i] = channels === 2
      ? Math.round((decodeChannel(base) + decodeChannel(base + bytesPerSample)) / 2)
      : decodeChannel(base);
  }
  if (sampleRate === 24000) return pcm;
  const outLength = Math.max(1, Math.round((frames * 24000) / sampleRate));
  const resampled = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const position = (i * sampleRate) / 24000;
    const index = Math.floor(position);
    const frac = position - index;
    const a = pcm[Math.min(index, frames - 1)] ?? 0;
    const b = pcm[Math.min(index + 1, frames - 1)] ?? 0;
    resampled[i] = Math.round(a + (b - a) * frac);
  }
  return resampled;
}

/**
 * Short structural description of a WAV header for error logs: the fmt
 * fields and the data chunk size, or why the header cannot be read.
 * Contains no audio and no user text.
 */
export function wavHeaderInfo(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const textAt = (offset: number, length: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (bytes.length < 12 || textAt(0, 4) !== "RIFF" || textAt(8, 4) !== "WAVE") return "not-wav";
  let offset = 12;
  let fmt = "";
  while (offset + 8 <= bytes.length) {
    const id = textAt(offset, 4);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt ") {
      if (size < 16 || body + size > bytes.length) return "bad-fmt";
      fmt = `fmt=${view.getUint16(body, true)} ch=${view.getUint16(body + 2, true)} rate=${view.getUint32(body + 4, true)} bits=${view.getUint16(body + 14, true)}`;
    } else if (id === "data") {
      return fmt ? `${fmt} data=${size}` : `no-fmt data=${size}`;
    }
    if (body + size > bytes.length) return fmt ? `${fmt} truncated` : "truncated";
    offset = body + size + (size % 2);
  }
  return fmt ? `${fmt} no-data` : "no-fmt";
}

function pcmToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** Reads one chunk of a Capri reply aloud: streams 24 kHz PCM over SSE. */
export async function handleSpeech(request: Request) {
  const auth = await authenticate(request);
  if ("error" in auth) return auth.error;
  const { supabase, userId } = auth;
  // Usage limits run before any Groq work: a user over the cap never reaches Groq.
  try {
    await checkVoiceUsage(supabase, userId);
  } catch (e) {
    const error = e instanceof Error ? e : new Error("Límite de uso alcanzado.");
    const status = e instanceof ChatUsageLimitError ? e.status : 500;
    return json(status, error.message);
  }
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return json(415, "Formato de solicitud no válido.");
  }
  const bytes = await readBoundedBody(request, MAX_SPEECH_REQUEST_BYTES);
  if (!bytes) return json(413, "La solicitud es demasiado grande.");
  let text: unknown;
  try {
    text = (JSON.parse(new TextDecoder().decode(bytes)) as { text?: unknown }).text;
  } catch {
    return json(400, "Solicitud inválida.");
  }
  if (typeof text !== "string" || !text.trim() || Array.from(text).length > MAX_SPEECH_CHARS) {
    return json(400, "Texto inválido para leer.");
  }
  const apiKey = groqApiKey();
  if (!apiKey) return json(500, "Falta configurar la IA.");
  let audio: string;
  try {
    const upstream = await fetchWithRetry(
      `${GROQ_API_BASE}/audio/speech`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: SPEECH_MODEL,
          input: text,
          voice: SPEECH_VOICE,
          response_format: "wav",
        }),
        signal: request.signal,
      },
      { signal: request.signal },
    );
    if (!upstream.ok) {
      const body = await upstream.text().catch(() => "");
      console.error("speech", upstream.status, body);
      // A Groq 429 is the shared TTS quota: say so (429 + notice) instead
      // of the generic 502, so the user knows when to try again.
      if (upstream.status === 429) {
        return json(
          429,
          groqRateLimitMessage({ status: 429, message: body }) ??
            "Groq está recibiendo demasiadas solicitudes. Espera un momento e inténtalo de nuevo.",
        );
      }
      return json(502, "No se pudo generar el audio.");
    }
    const raw = new Uint8Array(await upstream.arrayBuffer());
    const pcm = wavToPcm24k(raw);
    if (!pcm) {
      // Log what Groq actually sent (content type, size and the first 16
      // header bytes only — no audio, no user text) so the next failure
      // shows whether it was a WAV variant, another audio format or an
      // error payload, instead of guessing.
      console.error(
        "speech",
        "unexpected audio format from Groq",
        upstream.headers.get("content-type"),
        raw.length,
        String.fromCharCode(...raw.subarray(0, 16)),
        wavHeaderInfo(raw),
      );
      return json(502, "No se pudo generar el audio.");
    }
    audio = pcmToBase64(pcm);
  } catch (e) {
    if (isAbort(e)) return new Response(null, { status: 499 });
    console.error("speech", e);
    return json(502, "No se pudo generar el audio.");
  }
  // Groq TTS answers with a WAV file; the client expects OpenAI-style SSE
  // deltas with base64 PCM, so re-emit the audio in chunks.
  await recordVoiceUsage(supabase);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // Chunks must stay a multiple of 4 chars so each one is valid base64.
      for (let i = 0; i < audio.length; i += 16384) {
        controller.enqueue(
          sseEvent({ type: "speech.audio.delta", audio: audio.slice(i, i + 16384) }),
        );
      }
      controller.enqueue(sseEvent({ type: "speech.audio.done" }));
      controller.close();
    },
  });
  return sseResponse(stream);
}

/**
 * Validates a Whisper transcription payload. The upstream JSON is untrusted:
 * `text` must be a non-empty string within the transcript cap. Anything else
 * (missing field, a number, an object, an overlong string) is an invalid
 * response, not a transcription.
 */
export function parseTranscriptionResponse(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const text = (payload as { text?: unknown }).text;
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_TRANSCRIPT_CHARS) return null;
  return trimmed;
}

/**
 * Calls Groq Whisper and validates the response. Returns an error object
 * instead of throwing (except on abort, which the caller turns into a 499),
 * so the handler can answer with a clear 502.
 */
export type TranscribeOutput =
  | { text: string }
  | { error: string; rateLimited?: boolean };

export async function transcribeAudio(
  apiKey: string,
  file: File,
  signal?: AbortSignal,
): Promise<TranscribeOutput> {
  const form = new FormData();
  form.append("file", file, file.name || "audio.webm");
  form.append("model", TRANSCRIBE_MODEL);
  let upstream: Response;
  try {
    upstream = await fetchWithRetry(
      `${GROQ_API_BASE}/audio/transcriptions`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        ...(signal ? { signal } : {}),
      },
      { ...(signal ? { signal } : {}) },
    );
  } catch (e) {
    if (isAbort(e)) throw e;
    console.error("transcribe", e);
    return { error: "No se pudo transcribir el audio." };
  }
  if (!upstream.ok) {
    const body = await upstream.text().catch(() => "");
    console.error("transcribe", upstream.status, body);
    // A Groq 429 is the shared Whisper quota: mark it so the handler
    // answers 429 with the quota notice instead of a generic 502.
    if (upstream.status === 429) {
      return {
        error:
          groqRateLimitMessage({ status: 429, message: body }) ??
          "Groq está recibiendo demasiadas solicitudes. Espera un momento e inténtalo de nuevo.",
        rateLimited: true,
      };
    }
    return { error: "No se pudo transcribir el audio." };
  }
  let payload: unknown;
  try {
    payload = await upstream.json();
  } catch {
    console.error("transcribe", "invalid JSON from Groq");
    return { error: "La transcripción devolvió una respuesta inválida. Inténtalo de nuevo." };
  }
  const parsed = parseTranscriptionResponse(payload);
  if (!parsed) {
    console.error("transcribe", "invalid transcription payload from Groq");
    return { error: "La transcripción devolvió una respuesta inválida. Inténtalo de nuevo." };
  }
  return { text: parsed };
}

/** Turns a recorded voice note into text (streamed as SSE). */
export async function handleTranscribe(request: Request) {
  const auth = await authenticate(request);
  if ("error" in auth) return auth.error;
  const { supabase, userId } = auth;
  // Usage limits run before any Groq work: a user over the cap never reaches Groq.
  try {
    await checkVoiceUsage(supabase, userId);
  } catch (e) {
    const error = e instanceof Error ? e : new Error("Límite de uso alcanzado.");
    const status = e instanceof ChatUsageLimitError ? e.status : 500;
    return json(status, error.message);
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (
    !contentType.toLowerCase().startsWith("multipart/form-data;") ||
    !/boundary=/i.test(contentType)
  ) {
    return json(415, "Formato de audio no válido.");
  }
  const bytes = await readBoundedBody(request, MAX_TRANSCRIBE_REQUEST_BYTES);
  if (!bytes) return json(413, "La grabación es demasiado larga.");
  let file: FormDataEntryValue | null;
  try {
    const body = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(body).set(bytes);
    const form = await new Response(body, { headers: { "content-type": contentType } }).formData();
    file = form.get("file");
  } catch {
    return json(400, "Solicitud inválida.");
  }
  if (!(file instanceof File) || !file.type.startsWith("audio/"))
    return json(400, "Audio no válido.");
  if (file.size < 2048) return json(400, "La grabación quedó vacía. Inténtalo de nuevo.");
  if (file.size > MAX_AUDIO_BYTES) return json(413, "La grabación es demasiado larga.");
  const apiKey = groqApiKey();
  if (!apiKey) return json(500, "Falta configurar la IA.");
  let result: TranscribeOutput;
  try {
    result = await transcribeAudio(apiKey, file, request.signal);
  } catch (e) {
    if (isAbort(e)) return new Response(null, { status: 499 });
    console.error("transcribe", e);
    return json(502, "No se pudo transcribir el audio.");
  }
  if ("error" in result) {
    return json(result.rateLimited ? 429 : 502, result.error);
  }
  const text = result.text;
  await recordVoiceUsage(supabase);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(sseEvent({ type: "transcript.text.delta", delta: text }));
      controller.enqueue(sseEvent({ type: "transcript.text.done", text }));
      controller.close();
    },
  });
  return sseResponse(stream);
}

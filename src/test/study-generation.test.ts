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

import { handleStudyGenerate } from "@/lib/study.server";

const validQuiz = JSON.stringify({
  questions: [
    {
      question: "¿Cuánto es 2 + 2?",
      options: ["3", "4", "5", "6"],
      answer: 1,
      explanation: "2 + 2 es 4.",
    },
    {
      question: "¿Capital de México?",
      options: ["Guadalajara", "Monterrey", "Ciudad de México", "Puebla"],
      answer: 2,
      explanation: "La capital es Ciudad de México.",
    },
  ],
});

function fakeSupabase(studyGenerations = 0) {
  const builder: Record<string, (...args: never[]) => unknown> = {};
  builder["select"] = () => builder;
  builder["eq"] = () => builder;
  builder["insert"] = () => builder;
  builder["single"] = () => Promise.resolve({ data: { id: "quiz-1" }, error: null });
  builder["maybeSingle"] = () =>
    Promise.resolve({ data: { study_generations: studyGenerations }, error: null });
  builder["then"] = (resolve: (value: unknown) => void) => {
    resolve({ error: null });
  };
  const from = (_table: string) => builder;
  const rpc = vi.fn(async () => ({ error: null }));
  return { supabase: { from, rpc } as unknown as UserClient, rpc };
}

describe("generación de cuestionarios por tema", () => {
  beforeEach(() => {
    authenticateMock.mockReset();
    streamTextMock.mockReset();
    vi.stubEnv("GROQ_API_KEY", "groq-test-key");
    streamTextMock.mockReturnValue({ text: Promise.resolve(validQuiz) });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("genera el cuestionario y pasa streamRetries: 2 al modelo", async () => {
    const { supabase } = fakeSupabase();
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });
    const request = new Request("http://localhost/api/study", {
      method: "POST",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: JSON.stringify({ topic: "Vigas de concreto", count: 5 }),
    });

    const response = await handleStudyGenerate(request);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ quizId: "quiz-1" });
    expect(streamTextMock).toHaveBeenCalledTimes(1);
    expect(
      (streamTextMock.mock.calls[0]?.[0] as { streamRetries?: number }).streamRetries,
    ).toBe(2);
  });

  it("devuelve 429 y no llama al modelo al llegar a 10 cuestionarios en el día", async () => {
    const { supabase } = fakeSupabase(10);
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });
    const request = new Request("http://localhost/api/study", {
      method: "POST",
      headers: { authorization: "Bearer <redacted>", "content-type": "application/json" },
      body: JSON.stringify({ topic: "Vigas de concreto", count: 5 }),
    });
    const response = await handleStudyGenerate(request);

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("10") });
    expect(streamTextMock).not.toHaveBeenCalled();
  });
  it("devuelve 429 con aviso de cuota diaria si Groq limita la generación por TPD", async () => {
    const { supabase } = fakeSupabase();
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });
    const quotaError = Object.assign(
      new Error("Rate limit reached for model openai/gpt-oss-120b on tokens per day (TPD): Limit 200000, Used 200000."),
      { statusCode: 429 },
    );
    streamTextMock.mockRejectedValue(quotaError);
    const request = new Request("http://localhost/api/study", {
      method: "POST",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: JSON.stringify({ topic: "Vigas de concreto", count: 5 }),
    });

    const response = await handleStudyGenerate(request);

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      error: "Se alcanzó el límite diario de Groq. Vuelve mañana.",
    });
  });

  it("registra la generación en usage_daily al guardar el cuestionario", async () => {
    const { supabase, rpc } = fakeSupabase(0);
    authenticateMock.mockResolvedValue({ supabase, userId: "user-1" });
    const request = new Request("http://localhost/api/study", {
      method: "POST",
      headers: { authorization: "Bearer <redacted>", "content-type": "application/json" },
      body: JSON.stringify({ topic: "Vigas de concreto", count: 5 }),
    });

    const response = await handleStudyGenerate(request);

    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("increment_usage_daily", {
      p_day: expect.any(String),
      p_study_generations: 1,
    });
  });
});

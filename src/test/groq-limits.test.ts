import { describe, expect, it } from "vitest";
import { groqRateLimitMessage, isGroqRateLimit } from "@/lib/groq-limits";

const DAILY = "Rate limit reached for model openai/gpt-oss-120b in organization org_1 on tokens per day (TPD): Limit 200000, Used 199986. Please try again in 35m.";
const RPD = "Rate limit reached for model openai/gpt-oss-120b on requests per day (RPD): Limit 100, Used 100.";
const RPM = "Rate limit reached for model openai/gpt-oss-120b on requests per minute (RPM): Limit 10, Used 10.";

describe("límites de Groq", () => {
  it("un 429 con TPD o RPD es cuota diaria y dice que vuelva mañana", () => {
    expect(isGroqRateLimit({ statusCode: 429, message: DAILY })).toBe(true);
    expect(groqRateLimitMessage({ statusCode: 429, message: DAILY })).toBe(
      "Se alcanzó el límite diario de Groq. Vuelve mañana.",
    );
    expect(groqRateLimitMessage({ statusCode: 429, message: RPD })).toBe(
      "Se alcanzó el límite diario de Groq. Vuelve mañana.",
    );
  });

  it("un 429 con RPM es ráfaga y dice que espere un momento", () => {
    expect(groqRateLimitMessage({ statusCode: 429, message: RPM })).toBe(
      "Groq está recibiendo demasiadas solicitudes. Espera un momento e inténtalo de nuevo.",
    );
  });

  it("un 429 sin pista de ventana se trata como ráfaga", () => {
    expect(groqRateLimitMessage({ statusCode: 429, message: "Too Many Requests" })).toBe(
      "Groq está recibiendo demasiadas solicitudes. Espera un momento e inténtalo de nuevo.",
    );
  });

  it("detecta el límite por el mensaje aunque no traiga statusCode", () => {
    // El 2026-11-30 la cuota diaria agotada llegó sin statusCode 429 y el
    // usuario vio el mensaje genérico; el texto debe bastar para avisar.
    expect(isGroqRateLimit(new Error(DAILY))).toBe(true);
    expect(groqRateLimitMessage(new Error(DAILY))).toBe(
      "Se alcanzó el límite diario de Groq. Vuelve mañana.",
    );
    expect(isGroqRateLimit(new Error(RPM))).toBe(true);
  });

  it("un error que no es de límite no es cuota de Groq", () => {
    expect(isGroqRateLimit({ statusCode: 500, message: "Internal Server Error" })).toBe(false);
    expect(groqRateLimitMessage({ statusCode: 500, message: "Internal Server Error" })).toBeNull();
    expect(isGroqRateLimit(new Error("boom"))).toBe(false);
    expect(groqRateLimitMessage(new Error("boom"))).toBeNull();
    expect(isGroqRateLimit({ statusCode: 402, message: "Payment Required" })).toBe(false);
  });
});

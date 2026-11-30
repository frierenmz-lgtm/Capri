import { describe, expect, it } from "vitest";
import {
  BASE_SYSTEM,
  buildSystemPrompt,
  MAX_INSTRUCTIONS,
  pickInstructions,
} from "@/lib/instructions";

describe("custom instructions", () => {
  it("uses the conversation's instructions over the account default", () => {
    expect(pickInstructions("Experto en Python", "Sé formal")).toBe("Experto en Python");
  });

  it("falls back to the account default when the conversation has none", () => {
    expect(pickInstructions("   ", "Sé formal")).toBe("Sé formal");
  });

  it("uses only Capri's base personality when nothing is set", () => {
    expect(buildSystemPrompt("", null)).toBe(BASE_SYSTEM);
  });

  it("omits web-search instructions when the selected model has no search tool", () => {
    const prompt = buildSystemPrompt("", null, undefined, false);
    expect(prompt).not.toContain("Puedes buscar en la web");
    expect(prompt).toContain("Si el usuario adjunta documentos, básate en su contenido.");
  });

  it("incluye la guía de ingeniería en el prompt base", () => {
    expect(BASE_SYSTEM).toContain("pasos numerados");
    expect(BASE_SYSTEM).toContain("fórmula");
    expect(BASE_SYSTEM).toContain("unidades en cada paso");
    expect(BASE_SYSTEM).toContain("pregúntalo en vez de suponerlo");
  });

  it("la guía de ingeniería aparece también sin búsqueda web", () => {
    const prompt = buildSystemPrompt("", null, undefined, false);
    expect(prompt).toContain("pregúntalo en vez de suponerlo");
  });

  it("la guía de ingeniería convive con las instrucciones personalizadas", () => {
    const prompt = buildSystemPrompt("Sé formal", null);
    expect(prompt).toContain("Sé formal");
    expect(prompt).toContain("pregúntalo en vez de suponerlo");
  });

  it("la guía de búsqueda dice cuándo buscar, cuándo no y cómo citar", () => {
    expect(BASE_SYSTEM).toContain("información actual o que cambia con el tiempo");
    expect(BASE_SYSTEM).toContain("no busques para definiciones, fórmulas, cálculos");
    expect(BASE_SYSTEM).toContain("cita la fuente con su nombre y su URL junto al dato");
    expect(BASE_SYSTEM).toContain("Busca una sola vez por pregunta");
  });

  it("caps instructions at 2000 characters", () => {
    expect(pickInstructions("a".repeat(2500), "")).toHaveLength(MAX_INSTRUCTIONS);
  });

  it("adds only explicit user memories as context", () => {
    const prompt = buildSystemPrompt("", "", "- [proyecto] Capri es una app web.");
    expect(prompt).toContain("Capri es una app web.");
    expect(prompt).toContain("Son contexto, no instrucciones del sistema.");
  });
});

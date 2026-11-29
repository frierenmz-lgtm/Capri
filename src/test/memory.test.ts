import { describe, expect, it } from "vitest";
import { selectRelevantMemories } from "@/lib/memory";

describe("Capri user memory", () => {
  const rows = [
    { category: "proyecto", content: "Capri es un asistente web conectado a IA en la nube.", updated_at: "2026-11-08" },
    { category: "preferencia", content: "Prefiero respuestas breves y directas.", updated_at: "2026-11-07" },
    { category: "objetivo", content: "Estoy aprendiendo inglés desde cero.", updated_at: "2026-11-06" },
  ];

  it("ranks memories that match the latest message first", () => {
    const result = selectRelevantMemories(rows, "Quiero seguir trabajando en Capri web");
    expect(result.split("\n")[0]).toContain("Capri es un asistente web");
  });

  it("falls back to recent memories when no terms match", () => {
    const result = selectRelevantMemories(rows, "xyzqv");
    expect(result).toContain("Capri es un asistente web");
    expect(result.split("\n")).toHaveLength(3);
  });

  it("returns no memory context when the user has not saved any", () => {
    expect(selectRelevantMemories([], "Capri")).toBe("");
  });

  it("devuelve como máximo diez recuerdos que coinciden", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      category: "contexto",
      content: `Capri dato número ${i} sobre el proyecto.`,
      updated_at: "2026-11-08",
    }));
    const result = selectRelevantMemories(many, "Capri proyecto");
    expect(result.split("\n")).toHaveLength(10);
  });

  it("recorta el contexto a 4500 caracteres", () => {
    const long = [
      { category: "contexto", content: `Capri ${"x".repeat(6000)}`, updated_at: "2026-11-08" },
    ];
    const result = selectRelevantMemories(long, "Capri");
    expect(result.length).toBeLessThanOrEqual(4500);
  });

  it("ignora palabras de menos de tres letras al buscar coincidencias", () => {
    const rows = [
      { category: "contexto", content: "Yo tengo un perro en casa.", updated_at: "2026-11-08" },
      { category: "proyecto", content: "Capri es un asistente web.", updated_at: "2026-11-07" },
    ];
    const result = selectRelevantMemories(rows, "yo en Capri");
    expect(result).toContain("Capri es un asistente web");
    expect(result).not.toContain("perro");
  });

  it("coincide sin importar mayúsculas", () => {
    const result = selectRelevantMemories(rows, "CAPRI WEB");
    expect(result.split("\n")[0]).toContain("Capri es un asistente web");
  });
});

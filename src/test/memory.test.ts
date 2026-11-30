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

  it("la importancia desempatan recuerdos con la misma relevancia", () => {
    const tied = [
      { category: "contexto", content: "Capri puente viejo.", updated_at: "2026-11-20", importance: 1 },
      { category: "contexto", content: "Capri puente nuevo.", updated_at: "2026-11-20", importance: 5 },
    ];
    const result = selectRelevantMemories(tied, "puente");
    expect(result.split("\n")[0]).toContain("puente nuevo");
  });

  it("la recencia desempatan recuerdos con igual relevancia e importancia", () => {
    const now = new Date("2026-11-29T12:00:00-06:00");
    const tied = [
      { category: "contexto", content: "Capri puente viejo.", updated_at: "2026-10-01", importance: 3 },
      { category: "contexto", content: "Capri puente nuevo.", updated_at: "2026-11-28", importance: 3 },
    ];
    const result = selectRelevantMemories(tied, "puente", now);
    expect(result.split("\n")[0]).toContain("puente nuevo");
  });

  it("un término raro pesa más que uno común", () => {
    const filler = Array.from({ length: 5 }, (_, i) => ({
      category: "contexto",
      content: `Capri dato común número ${i}.`,
      updated_at: "2026-11-20",
      importance: 3,
    }));
    const candidates = [
      ...filler,
      { category: "contexto", content: "Capri otro dato.", updated_at: "2026-11-20", importance: 3 },
      { category: "contexto", content: "Voladizo especial.", updated_at: "2026-11-20", importance: 3 },
    ];
    const result = selectRelevantMemories(candidates, "capri voladizo");
    expect(result.split("\n")[0]).toContain("Voladizo especial");
  });

  it("un recuerdo corto pesa más que uno largo con la misma coincidencia", () => {
    const candidates = [
      { category: "contexto", content: `Voladizo largo ${"relleno ".repeat(100)}`, updated_at: "2026-11-20", importance: 3 },
      { category: "contexto", content: "Voladizo corto.", updated_at: "2026-11-20", importance: 3 },
    ];
    const result = selectRelevantMemories(candidates, "voladizo");
    expect(result.split("\n")[0]).toContain("Voladizo corto");
  });

  it("sin coincidencias, el fallback respeta importancia antes que el orden de entrada", () => {
    const candidates = [
      { category: "contexto", content: "Primer recuerdo.", updated_at: "2026-11-20", importance: 1 },
      { category: "contexto", content: "Segundo recuerdo.", updated_at: "2026-11-20", importance: 5 },
      { category: "contexto", content: "Tercer recuerdo.", updated_at: "2026-11-20", importance: 3 },
    ];
    const result = selectRelevantMemories(candidates, "xyzqv");
    expect(result.split("\n")[0]).toContain("Segundo recuerdo");
  });

  it("una fecha inválida no rompe la selección", () => {
    const now = new Date("2026-11-29T12:00:00-06:00");
    const candidates = [
      { category: "contexto", content: "Capri válido.", updated_at: "no-fecha", importance: 3 },
      { category: "contexto", content: "Capri también.", updated_at: "2026-11-28", importance: 3 },
    ];
    const result = selectRelevantMemories(candidates, "Capri", now);
    expect(result.split("\n")[0]).toContain("Capri también");
    expect(result).toContain("Capri válido");
  });
});

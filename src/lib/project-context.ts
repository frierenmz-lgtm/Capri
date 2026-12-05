import { documentText } from "./images";

/** Most project files Capri reads as context in a single turn. */
export const MAX_PROJECT_FILES = 4;
/** Total text characters from project files in a single turn. Lowered from
 * 24,000 on 2026-12-05 (carga y tokens): relevance selection already sends
 * the most useful files first, so the cut falls on the least relevant text,
 * and a project-thread turn drops from ~14,000 to ~11,000 input tokens. */
export const MAX_PROJECT_CONTEXT_CHARS = 12_000;
export const MAX_PROJECT_NAME = 80;

const RECENCY_RECENT_DAYS = 7;
const RECENCY_FRESH_DAYS = 30;

/** Lowercases and strips accents, so "cálculo" matches "calculo". */
function foldText(value: string): string {
  return value
    .toLocaleLowerCase("es-MX")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** Query terms worth matching: letters or digits, at least three long. */
function queryTerms(query: string): Set<string> {
  return new Set((foldText(query).match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 80));
}

/** +2 when the file is at most a week old, +1 within a month, else 0. */
function recencyBonus(createdAt: string, nowMs: number): number {
  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(createdMs)) return 0;
  const ageDays = (nowMs - createdMs) / 86_400_000;
  return ageDays <= RECENCY_RECENT_DAYS ? 2 : ageDays <= RECENCY_FRESH_DAYS ? 1 : 0;
}

/**
 * Most relevant files first: 10 points per distinct query term in the file
 * name (extension stripped, accents ignored), plus the recency bonus. With
 * no query the score is recency only, so the order stays most-recent-first.
 * `now` exists so tests can pin the recency cutoff.
 */
export function selectProjectFiles<T extends { name: string; created_at: string }>(
  files: T[],
  query = "",
  maxFiles = MAX_PROJECT_FILES,
  now: Date = new Date(),
): T[] {
  const terms = queryTerms(query);
  const nowMs = now.getTime();
  return [...files]
    .map((file, index) => {
      const baseName = foldText(file.name.replace(/\.[^.]*$/, ""));
      let matched = 0;
      for (const term of terms) if (baseName.includes(term)) matched += 1;
      return { file, index, score: matched * 10 + recencyBonus(file.created_at, nowMs) };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.file.created_at.localeCompare(a.file.created_at) ||
        a.file.name.localeCompare(b.file.name) ||
        a.index - b.index,
    )
    .slice(0, maxFiles)
    .map(({ file }) => file);
}

/**
 * Shares the text budget across the downloaded files, in order. Files past the
 * budget are cut (or dropped when nothing is left); callers keep the note.
 */
export function budgetProjectTexts(
  files: { name: string; text: string }[],
  maxChars = MAX_PROJECT_CONTEXT_CHARS,
): { name: string; text: string; cut: boolean }[] {
  let remaining = maxChars;
  return files.map(({ name, text }) => {
    if (remaining <= 0) return { name, text: "", cut: text.length > 0 };
    const body = text.slice(0, remaining);
    remaining -= body.length;
    return { name, text: body, cut: text.length > body.length };
  });
}

/** Project instructions replace the account default; an empty project falls back to it. */
export function pickFallbackInstructions(
  project?: string | null,
  defaults?: string | null,
): string | null | undefined {
  return project?.trim() ? project : defaults;
}

/** The text block Capri receives for one project text file. */
export function projectFileText(name: string, content: string): string {
  return documentText(name, content);
}

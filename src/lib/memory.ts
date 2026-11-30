export type CapriMemoryRow = { content: string; category: string; updated_at: string; importance?: number };

const MAX_MATCHING_MEMORIES = 10;
const FALLBACK_MEMORIES = 5;
const MAX_CONTEXT_CHARS = 4500;
const RECENCY_RECENT_DAYS = 7;
const RECENCY_FRESH_DAYS = 30;

/** Rank saved memories for the latest user turn.
 *
 * Score = 10 * relevance + importance + recency, where:
 * - relevance is the IDF-weighted overlap between the query terms and the
 *   memory text, divided by a mild length norm (1 + log10(1 + words)), so a
 *   term that appears in every memory barely counts, a rare term counts a
 *   lot, and a long memory does not win just by matching more words;
 * - importance is 1-5 (default 3) and recency is +2 within 7 days, +1 within
 *   30 days, else 0, so they break ties between equally relevant memories
 *   but do not outweigh a match on a discriminative term.
 * Rows with no matching term fall back to the five highest-scoring by
 * importance + recency. `now` exists so tests can pin the recency cutoff. */
export function selectRelevantMemories(rows: CapriMemoryRow[], query: string, now: Date = new Date()): string {
  if (!rows.length) return "";
  const terms = new Set((query.toLocaleLowerCase("es-MX").match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 80));
  const texts = rows.map((row) => `${row.category} ${row.content}`.toLocaleLowerCase("es-MX"));
  const docCount = new Map<string, number>();
  for (const term of terms) {
    let count = 0;
    for (const text of texts) if (text.includes(term)) count += 1;
    docCount.set(term, count);
  }
  const nowMs = now.getTime();
  const ranked = rows
    .map((row, index) => {
      const text = texts[index] ?? "";
      const wordCount = text.split(/\s+/u).filter(Boolean).length;
      const lengthNorm = 1 + Math.log10(1 + wordCount);
      let relevance = 0;
      for (const term of terms) {
        const df = docCount.get(term) ?? 0;
        if (df > 0 && text.includes(term)) relevance += Math.log(1 + rows.length / df);
      }
      relevance /= lengthNorm;
      const rawImportance = typeof row.importance === "number" && Number.isFinite(row.importance) ? row.importance : 3;
      const importance = Math.min(5, Math.max(1, rawImportance));
      const updatedMs = Date.parse(row.updated_at);
      const ageDays = Number.isFinite(updatedMs) ? (nowMs - updatedMs) / 86_400_000 : Number.POSITIVE_INFINITY;
      const recency = ageDays <= RECENCY_RECENT_DAYS ? 2 : ageDays <= RECENCY_FRESH_DAYS ? 1 : 0;
      return {
        row,
        index,
        relevance,
        updatedMs: Number.isFinite(updatedMs) ? updatedMs : 0,
        score: relevance * 10 + importance + recency,
      };
    })
    .sort((a, b) => b.score - a.score || b.updatedMs - a.updatedMs || a.index - b.index);
  const matching = ranked.filter((item) => item.relevance > 0).slice(0, MAX_MATCHING_MEMORIES);
  const selected = matching.length ? matching : ranked.slice(0, FALLBACK_MEMORIES);
  return selected.map(({ row }) => `- [${row.category}] ${row.content}`).join("\n").slice(0, MAX_CONTEXT_CHARS);
}

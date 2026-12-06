/**
 * Per-user usage limits for Capri. The Groq free tier is shared by every user
 * of the app, so Capri enforces its own caps before calling the model: a
 * daily chat-message limit and a per-minute burst limit. The daily counter
 * lives in `usage_daily` (one row per user per day, dated in Mexico City
 * time); the burst window is counted from the `messages` table. Study quiz
 * generations and voice actions (speech/transcribe) have their own daily
 * counters in the same row, because the chat cap does not cover /api/study,
 * /api/speech or /api/transcribe.
 *
 * Recalibrated 2026-12-06 for Groq's free limits effective 2026-12-14:
 * 10 requests/minute and 100 requests/day per model (gpt-oss-120b/20b),
 * Whisper 30 audio minutes/hour and 2 hours/day, all shared at the
 * organization level. One chat turn costs ~2 requests on 120B (chat +
 * memory extraction; +1 title on the first turn), so 25 messages/day per
 * user is at most ~51 requests: no single user can exhaust the shared
 * 100/day pool. Study is 10/day (10 requests). Voice is 20 actions/day:
 * at most 40 audio minutes per user (2 min max per action) against
 * Whisper's 2 hours/day shared, and 20 requests against its 100/day.
 * These constants are the free-tier caps; per-plan limits will read from a
 * plans table later.
 */
export const MAX_CHAT_MESSAGES_PER_DAY = 25;
export const MAX_CHAT_MESSAGES_PER_MINUTE = 3;
export const MAX_STUDY_GENERATIONS_PER_DAY = 10;
export const MAX_VOICE_ACTIONS_PER_DAY = 20;
export const USAGE_TIME_ZONE = "America/Mexico_City";

/** YYYY-MM-DD in the usage timezone. */
export function usageDayKey(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: USAGE_TIME_ZONE });
}

export function isDailyLimitReached(
  count: number,
  limit = MAX_CHAT_MESSAGES_PER_DAY,
): boolean {
  return count >= limit;
}

export function isBurstLimitReached(
  count: number,
  limit = MAX_CHAT_MESSAGES_PER_MINUTE,
): boolean {
  return count >= limit;
}

export function dailyLimitMessage(limit = MAX_CHAT_MESSAGES_PER_DAY): string {
  return `Llegaste al límite de ${limit} mensajes de hoy. Vuelve mañana.`;
}

export function studyLimitMessage(limit = MAX_STUDY_GENERATIONS_PER_DAY): string {
  return `Llegaste al límite de ${limit} cuestionarios de hoy. Vuelve mañana.`;
}

export function voiceLimitMessage(limit = MAX_VOICE_ACTIONS_PER_DAY): string {
  return `Llegaste al límite de ${limit} acciones de voz de hoy. Vuelve mañana.`;
}

export function burstLimitMessage(): string {
  return "Estás enviando mensajes muy rápido. Espera un momento e inténtalo de nuevo.";
}

/**
 * Per-user usage limits for Capri. The Groq free tier is shared by every user
 * of the app (1,000 requests/day across all accounts), so Capri enforces its
 * own caps before calling the model: a daily chat-message limit and a
 * per-minute burst limit. The daily counter lives in `usage_daily` (one row
 * per user per day, dated in Mexico City time); the burst window is counted
 * from the `messages` table. Study quiz generations and voice actions
 * (speech/transcribe) have their own daily counters in the same row, because
 * the chat cap does not cover /api/study, /api/speech or /api/transcribe.
 * These constants are the free-tier caps; per-plan limits will read from a
 * plans table later.
 */
export const MAX_CHAT_MESSAGES_PER_DAY = 100;
export const MAX_CHAT_MESSAGES_PER_MINUTE = 10;
export const MAX_STUDY_GENERATIONS_PER_DAY = 20;
export const MAX_VOICE_ACTIONS_PER_DAY = 50;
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

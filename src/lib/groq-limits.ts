/**
 * Groq rate-limit errors: how to recognize them and what to tell the user.
 *
 * Groq's free limits are shared by the whole organization (all users draw
 * from the same pool), so when they are hit the app must say so in Spanish
 * instead of failing with a generic error. A 429 from Groq names the window
 * it hit ("on tokens per day (TPD)", "on requests per day (RPD)", "on
 * requests per minute (RPM)"), so the message can tell the user whether to
 * wait a moment or come back tomorrow. The per-user caps in
 * `usage-limits.ts` never reach this code: they are enforced before any
 * Groq call and return their own message.
 */

function errorMessage(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message;
  const message = (value as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : "";
}

function errorStatus(value: unknown): number | undefined {
  const status =
    (value as { status?: unknown } | null)?.status ??
    (value as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === "number" ? status : undefined;
}

/** True when the value looks like a Groq rate-limit (429) failure. */
export function isGroqRateLimit(value: unknown): boolean {
  if (errorStatus(value) === 429) return true;
  return /rate limit|too many requests|\b429\b/i.test(errorMessage(value));
}

/**
 * Spanish notice for a Groq rate-limit failure, or null when it is not one.
 * A daily quota ("per day", TPD, RPD) tells the user to come back tomorrow;
 * anything else is treated as a per-minute burst and tells them to wait.
 */
export function groqRateLimitMessage(value: unknown): string | null {
  if (!isGroqRateLimit(value)) return null;
  if (/per day|daily|\bTPD\b|\bRPD\b/i.test(errorMessage(value))) {
    return "Se alcanzó el límite diario de Groq. Vuelve mañana.";
  }
  return "Groq está recibiendo demasiadas solicitudes. Espera un momento e inténtalo de nuevo.";
}

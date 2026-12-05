import { authenticate, json } from "./auth-request.server";

/**
 * Error logging without storing sensitive data. Errors are persisted to the
 * `error_logs` table (migration 0018) so they survive Vercel's ~1h Hobby log
 * retention, and so browser errors — invisible until now — are captured at
 * all. Two writers share `persistErrorLog`: the server console.error wrapper
 * in error-capture.ts (fire-and-forget, no request context, user_id NULL)
 * and the /api/log-error endpoint below (authenticated browser reports).
 *
 * What is never stored: message text, request bodies, file contents, and
 * anything that looks like a key or token (see redactErrorText). Rows are
 * truncated and deduplicated, and client reports are capped per user, so a
 * logging loop cannot flood the table.
 */

/** Max client error reports per user per rolling 24h. */
export const MAX_CLIENT_ERROR_REPORTS_PER_DAY = 50;
export const MAX_ERROR_MESSAGE_CHARS = 500;
export const MAX_ERROR_STACK_CHARS = 4000;

/** Patterns that must never be stored: keys, tokens, credentials. */
const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9]{8,}/g,
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /(api[_-]?key|apikey|token|secret|password)\s*[:=]\s*\S+/gi,
  /sb_secret_[A-Za-z0-9_-]+/g,
  /sb_publishable_[A-Za-z0-9_-]+/g,
];

export function redactErrorText(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "[redacted]");
  return out;
}

export function truncateErrorText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

export type ErrorLogInput = {
  area: string;
  message: string;
  stack?: string | null;
  route?: string | null;
  userId?: string | null;
  source: "server" | "client";
};

// Dedupe + per-instance daily cap: the same error text is persisted at most
// once per 5 minutes, and at most 500 rows per day per server instance, so a
// loop that logs on every request cannot flood the table.
const recentErrors = new Map<string, number>();
let persistedToday = 0;
let persistedDay = "";
const DEDUPE_WINDOW_MS = 5 * 60_000;
const MAX_PERSISTED_PER_DAY_PER_INSTANCE = 500;

function shouldPersist(key: string): boolean {
  const now = Date.now();
  const day = new Date(now).toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
  if (day !== persistedDay) {
    persistedDay = day;
    persistedToday = 0;
  }
  if (persistedToday >= MAX_PERSISTED_PER_DAY_PER_INSTANCE) return false;
  const last = recentErrors.get(key);
  if (last !== undefined && now - last < DEDUPE_WINDOW_MS) return false;
  recentErrors.set(key, now);
  persistedToday += 1;
  if (recentErrors.size > 1000) {
    for (const [k, t] of recentErrors) if (now - t > DEDUPE_WINDOW_MS) recentErrors.delete(k);
  }
  return true;
}

/**
 * Persists one redacted error row with the service-role client (server-only).
 * Never throws and never logs: logging must never break the request it
 * reports on, and a failure here must not recurse into the console.error
 * wrapper that calls it (the Vercel log still holds the original error).
 */
export async function persistErrorLog(input: ErrorLogInput): Promise<void> {
  const message = truncateErrorText(redactErrorText(input.message), MAX_ERROR_MESSAGE_CHARS);
  const key = `${input.source}:${input.area}:${message.slice(0, 200)}`;
  if (!shouldPersist(key)) return;
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("error_logs").insert({
      user_id: input.userId ?? null,
      source: input.source,
      area: truncateErrorText(input.area.trim() || "unknown", 100),
      message,
      stack: input.stack
        ? truncateErrorText(redactErrorText(input.stack), MAX_ERROR_STACK_CHARS)
        : null,
      route: input.route ? truncateErrorText(input.route, 200) : null,
    });
    if (error) {
      // Swallowed on purpose (see above): do not call console.error here.
      return;
    }
  } catch {
    // Swallowed on purpose (see above).
    return;
  }
}

/**
 * POST /api/log-error — accepts one browser error report from an
 * authenticated user. Validates the shape and caps reports per user, then
 * persists through the same redacting path as server errors.
 */
export async function handleLogError(request: Request) {
  const auth = await authenticate(request);
  if ("error" in auth) return auth.error;
  const { supabase, userId } = auth;
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return json(415, "Formato de solicitud no válido.");
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, "Solicitud inválida.");
  }
  const { area, message, stack, route } = (body ?? {}) as {
    area?: unknown;
    message?: unknown;
    stack?: unknown;
    route?: unknown;
  };
  if (
    typeof area !== "string" ||
    !area.trim() ||
    area.length > 100 ||
    typeof message !== "string" ||
    !message.trim() ||
    message.length > 2000 ||
    (stack !== undefined && (typeof stack !== "string" || stack.length > 20000)) ||
    (route !== undefined && (typeof route !== "string" || route.length > 500))
  ) {
    return json(400, "Reporte inválido.");
  }
  // Abuse protection: at most 50 reports per user per rolling 24h. A count
  // failure fails open: the report is still worth keeping.
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { count, error } = await supabase
      .from("error_logs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .gte("created_at", since);
    if (!error && (count ?? 0) >= MAX_CLIENT_ERROR_REPORTS_PER_DAY) {
      return json(429, "Demasiados reportes de error. Inténtalo mañana.");
    }
  } catch (e) {
    console.error("count error reports", e);
  }
  await persistErrorLog({
    area,
    message,
    stack: typeof stack === "string" ? stack : null,
    route: typeof route === "string" ? route : null,
    userId,
    source: "client",
  });
  return Response.json({ ok: true });
}

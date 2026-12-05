import { authHeaders } from "./voice";

/**
 * Browser error reporting: sends client errors to /api/log-error, where they
 * are redacted and stored in the `error_logs` table (see error-log.server).
 * Until now browser errors went nowhere in production — the root error
 * boundary only forwards to Lovable editor hooks, which do not exist outside
 * the editor preview. Throttled so a logging loop cannot spam the endpoint:
 * at most one report per 5 seconds and 10 per page session; reporting never
 * throws and never reports its own failures.
 */

let installed = false;
let lastSentAt = 0;
let sentThisSession = 0;
const MIN_INTERVAL_MS = 5_000;
const MAX_PER_SESSION = 10;

export function reportClientError(error: unknown, area = "client"): void {
  if (typeof window === "undefined" || typeof fetch === "undefined") return;
  const now = Date.now();
  if (now - lastSentAt < MIN_INTERVAL_MS || sentThisSession >= MAX_PER_SESSION) return;
  lastSentAt = now;
  sentThisSession += 1;
  const message = error instanceof Error ? error.message || error.name : String(error);
  const stack = error instanceof Error ? (error.stack ?? null) : null;
  void (async () => {
    try {
      await fetch("/api/log-error", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({
          area,
          message: message.slice(0, 500),
          stack,
          route: window.location.pathname,
        }),
        keepalive: true,
      });
    } catch {
      // Reporting must never throw or report itself.
    }
  })();
}

export function installClientErrorReporting(): void {
  if (typeof window === "undefined" || installed) return;
  installed = true;
  window.addEventListener("error", (event) =>
    reportClientError(event.error ?? event.message, "window_error"),
  );
  window.addEventListener("unhandledrejection", (event) =>
    reportClientError(event.reason, "unhandled_rejection"),
  );
}

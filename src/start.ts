import { createStart, createCsrfMiddleware, createMiddleware } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";

import { renderErrorPage } from "./lib/error-page";
import { buildContentSecurityPolicy, createCspNonce } from "./lib/security-headers";
import { attachSupabaseAuth } from "@/integrations/supabase/auth-attacher";

const contentSecurityPolicyMiddleware = createMiddleware().server(async ({ next, request }) => {
  const nonce = createCspNonce();
  setResponseHeader("Content-Security-Policy", buildContentSecurityPolicy(nonce));

  if (request.headers.get("accept")?.includes("text/html")) {
    // A nonce is unique to one response and must never be reused from a shared cache.
    setResponseHeader("Cache-Control", "private, no-store");
  }

  return next({ context: { nonce } });
});

const errorMiddleware = createMiddleware().server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

// Start installs this automatically when src/start.ts is absent; defining the
// file opts out, so re-add it explicitly to keep server functions protected
// from cross-site requests.
const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

export const startInstance = createStart(() => ({
  functionMiddleware: [attachSupabaseAuth],
  requestMiddleware: [contentSecurityPolicyMiddleware, errorMiddleware, csrfMiddleware],
}));

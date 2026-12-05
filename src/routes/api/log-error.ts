import { createFileRoute } from "@tanstack/react-router";
import { handleLogError } from "@/lib/error-log.server";

export const Route = createFileRoute("/api/log-error")({
  server: { handlers: { POST: ({ request }) => handleLogError(request) } },
});

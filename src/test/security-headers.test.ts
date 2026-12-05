import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Los encabezados de seguridad se sirven desde vercel.json (el hosting es
 * Vercel). La CSP permite solo scripts propios más los dos inline que
 * TanStack Start emite en cada página (restauración de scroll y límite de
 * streaming): si el framework cambia esos scripts, los hashes dejan de
 * coincidir y la página se rompe, así que este test los fija. Para
 * recalcularlos: descargar el HTML de la página principal y hacer el
 * SHA-256 en base64 de cada <script> inline.
 */
describe("encabezados de seguridad (vercel.json)", () => {
  function cspValue(): string {
    const config = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as {
      headers: { source: string; headers: { key: string; value: string }[] }[];
    };
    const entry = config.headers.find((h) => h.source === "/(.*)");
    return entry?.headers.find((h) => h.key === "Content-Security-Policy")?.value ?? "";
  }

  function directive(csp: string, name: string): string {
    return (
      csp
        .split(";")
        .map((d) => d.trim())
        .find((d) => d.startsWith(name)) ?? ""
    );
  }

  it("sirve una CSP que permite solo los scripts propios y los dos inline del framework", () => {
    const csp = cspValue();
    const scriptSrc = directive(csp, "script-src");
    expect(scriptSrc).toContain("'self'");
    // Restauración de scroll de TanStack Router.
    expect(scriptSrc).toContain("'sha256-zFML+AEdb/HsbX66VlYzBOqJKNNHs5/WNGYP8JiblyY='");
    // Límite de streaming ($tsr-stream-boundary).
    expect(scriptSrc).toContain("'sha256-REkTQ3mZNdOnZ0xWxlKdqBEAWdIVpJdIT6tm57gvq8Y='");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
  });

  it("la CSP deja pasar lo que la app sí usa y bloquea el resto", () => {
    const csp = cspValue();
    expect(directive(csp, "style-src")).toContain("https://fonts.googleapis.com");
    expect(directive(csp, "font-src")).toContain("https://fonts.gstatic.com");
    expect(directive(csp, "img-src")).toContain("https://*.supabase.co");
    expect(directive(csp, "connect-src")).toContain("https://*.supabase.co");
    expect(directive(csp, "connect-src")).toContain("wss://*.supabase.co");
    expect(directive(csp, "object-src")).toBe("object-src 'none'");
    expect(directive(csp, "base-uri")).toBe("base-uri 'self'");
    expect(directive(csp, "frame-ancestors")).toContain("'self'");
  });
});

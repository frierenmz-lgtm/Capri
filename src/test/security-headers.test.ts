import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildContentSecurityPolicy, createCspNonce } from "@/lib/security-headers";

function directive(csp: string, name: string): string {
  return (
    csp
      .split(";")
      .map((value) => value.trim())
      .find((value) => value.split(/\s+/, 1)[0] === name) ?? ""
  );
}

describe("Content Security Policy", () => {
  it("no deja una política estática de Vercel que pueda bloquear la CSP dinámica", () => {
    const config = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as {
      headers: { headers: { key: string; value: string }[] }[];
    };
    const configuredHeaders = config.headers.flatMap((entry) => entry.headers);
    expect(
      configuredHeaders.some((header) => header.key.toLowerCase() === "content-security-policy"),
    ).toBe(false);
  });

  it("usa nonces aleatorios para scripts sin habilitar unsafe-inline ni unsafe-eval", () => {
    const nonce = createCspNonce();
    const otherNonce = createCspNonce();
    const csp = buildContentSecurityPolicy(nonce);
    const scriptSrc = directive(csp, "script-src");

    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(otherNonce).not.toBe(nonce);
    expect(scriptSrc).toBe(`script-src 'self' 'nonce-${nonce}'`);
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
    expect(directive(csp, "style-src")).toContain("'unsafe-inline' https://fonts.googleapis.com");
    expect(directive(csp, "font-src")).toContain("https://fonts.gstatic.com");
    expect(directive(csp, "img-src")).toContain("https://*.supabase.co");
    expect(directive(csp, "connect-src")).toContain("https://*.supabase.co");
    expect(directive(csp, "connect-src")).toContain("wss://*.supabase.co");
    expect(directive(csp, "object-src")).toBe("object-src 'none'");
    expect(directive(csp, "base-uri")).toBe("base-uri 'self'");
    expect(directive(csp, "frame-ancestors")).toContain("'self'");
  });
});

const runtimeDescribe = process.env["SECURITY_TEST_BASE_URL"] ? describe : describe.skip;

runtimeDescribe("HTML SSR servido en producción", () => {
  async function fetchAndCheck(path: string) {
    const response = await fetch(`${process.env["SECURITY_TEST_BASE_URL"]}${path}`, {
      headers: { Accept: "text/html" },
      redirect: "manual",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("cache-control")).toContain("no-store");

    const html = await response.text();
    const csp = response.headers.get("content-security-policy") ?? "";
    const nonceSource = directive(csp, "script-src")
      .split(/\s+/)
      .find((source) => source.startsWith("'nonce-") && source.endsWith("'"));
    const nonce = nonceSource?.slice("'nonce-".length, -1);
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(directive(csp, "script-src")).not.toContain("'unsafe-inline'");
    expect(directive(csp, "script-src")).not.toContain("'unsafe-eval'");

    const document = new DOMParser().parseFromString(html, "text/html");
    expect(document.querySelector('meta[property="csp-nonce"]')?.getAttribute("content")).toBe(
      nonce,
    );
    const inlineScripts = [...document.querySelectorAll("script:not([src])")];
    expect(inlineScripts.length).toBeGreaterThan(0);
    for (const script of inlineScripts) {
      expect(script.getAttribute("nonce")).toBe(nonce);
    }
    return nonce;
  }

  it.each(["/", "/chat"])("sirve scripts inline con un nonce propio en %s", async (path) => {
    const firstNonce = await fetchAndCheck(path);
    const secondNonce = await fetchAndCheck(path);
    expect(secondNonce).not.toBe(firstNonce);
  });
});

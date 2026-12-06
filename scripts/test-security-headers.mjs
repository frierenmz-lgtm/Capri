import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const vitestBin = resolve(root, "node_modules/vitest/vitest.mjs");

async function findFreePort() {
  const server = createTcpServer();
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No se pudo elegir un puerto local.");
  await new Promise((resolveClose, reject) => {
    server.close((error) => (error ? reject(error) : resolveClose()));
  });
  return address.port;
}

const port = await findFreePort();
const baseUrl = `http://127.0.0.1:${port}`;
const runtimeModule = await import(resolve(root, ".output/server/index.mjs"));
const runtime = runtimeModule.default;
const server = createServer(async (incoming, outgoing) => {
  try {
    const headers = new Headers();
    for (const [name, rawValue] of Object.entries(incoming.headers)) {
      if (rawValue !== undefined)
        headers.set(name, Array.isArray(rawValue) ? rawValue.join(", ") : rawValue);
    }
    const host = incoming.headers.host ?? `127.0.0.1:${port}`;
    const request = new Request(`http://${host}${incoming.url ?? "/"}`, {
      method: incoming.method ?? "GET",
      headers,
    });
    const response = await runtime.fetch(
      request,
      {},
      { waitUntil: (task) => void Promise.resolve(task).catch(() => {}) },
    );
    outgoing.statusCode = response.status;
    response.headers.forEach((value, name) => outgoing.setHeader(name, value));
    if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
    else outgoing.end();
  } catch (error) {
    console.error(error);
    outgoing.statusCode = 500;
    outgoing.end("Runtime SSR test server failed.");
  }
});

await new Promise((resolveListen, reject) => {
  server.once("error", reject);
  server.listen(port, "127.0.0.1", resolveListen);
});

try {
  let ready = false;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(1_000) });
      if (response.status < 500) {
        ready = true;
        break;
      }
    } catch {
      await delay(200);
    }
  }
  if (!ready) throw new Error("El handler Nitro de producción no respondió a tiempo.");

  const test = spawn(process.execPath, [vitestBin, "run", "src/test/security-headers.test.ts"], {
    cwd: root,
    env: { ...process.env, SECURITY_TEST_BASE_URL: baseUrl },
    stdio: "inherit",
  });
  const status = await new Promise((resolveExit, reject) => {
    test.once("error", reject);
    test.once("exit", (code) => resolveExit(code ?? 1));
  });
  if (status !== 0) process.exitCode = status;
} finally {
  server.close();
}

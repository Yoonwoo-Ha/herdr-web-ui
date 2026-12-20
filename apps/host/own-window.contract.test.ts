import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "./index.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function server() {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-own-window-"));
  // a build of its own: the page is the app's shell, never the "not built yet" text of a checkout without one
  const distDir = join(stateDir, "fixture-dist");
  mkdirSync(distDir);
  writeFileSync(join(distDir, "index.html"), "<!doctype html><html><head><title>fixture shell</title></head><body></body></html>");
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, distDir, token: "", tailscaleOwner: null, machines: false, sidecar: false });
  cleanup.push(async () => { await app.stop(); rmSync(stateDir, { recursive: true, force: true }); });
  return { app, stateDir, base: `http://127.0.0.1:${app.port}` };
}

const health = async (base: string, headers: Record<string, string> = {}) => (await fetch(`${base}/api/health?scope=bridge`, { headers })).json() as Promise<{ own_window?: { port: number } }>;

it("tells this PC's own window the port it signs in back to, and no forwarded window", async () => {
  const { app, base } = server();
  expect((await health(base)).own_window).toEqual({ port: app.port });
  expect((await health(base, { "x-forwarded-for": "100.64.0.9", "x-forwarded-proto": "https" })).own_window).toBeUndefined();
});

it("serves the sign-in return as the app's page and never logs or keeps its code", async () => {
  const { base, stateDir } = server();
  const answer = await fetch(`${base}/callback?code=secret-code-123&state=secret-state-456`);
  expect(answer.status).toBe(200);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  expect(await answer.text()).toContain("<title>fixture shell</title>");
  const log = readFileSync(join(stateDir, "http-requests.jsonl"), "utf8");
  expect(log).toContain('"route":"static"');
  expect(log).not.toContain("secret-code-123");
  expect(log).not.toContain("secret-state-456");
});

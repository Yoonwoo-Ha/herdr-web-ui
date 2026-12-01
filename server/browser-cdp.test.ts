import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BROWSER_INSTRUCTIONS, cdpLaunch, withInstructions } from "./browser-cdp.ts";

const dir = mkdtempSync(join(tmpdir(), "ovis-browser-cdp-"));
const token = "t".repeat(43);
writeFileSync(join(dir, "claude-k.token"), `${token}\n`, { mode: 0o600 });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the built-in browser's MCP launch", () => {
  it("hands the server it starts the endpoint, and the token as a header in the environment, never in an address or the arguments", async () => {
    const tokenFile = join(dir, "claude-k.token");
    const echo = "process.stdin.on('data', (line) => process.stdout.write(JSON.stringify({ heard: String(line).trim(), endpoint: process.env.PLAYWRIGHT_MCP_CDP_ENDPOINT, headers: process.env.PLAYWRIGHT_MCP_CDP_HEADERS, url: process.env.OVIS_BROWSER_CDP_URL, file: process.env.OVIS_BROWSER_TOKEN_FILE, argv: process.argv.join(' ') })))";
    const run = Bun.spawn([process.execPath, join(import.meta.dir, "browser-cdp.ts"), "--endpoint", "http://127.0.0.1:4321", "--token-file", tokenFile, "--", process.execPath, "-e", echo, "--", "a"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    run.stdin.write("hello\n");
    run.stdin.end();
    const answer = JSON.parse(await new Response(run.stdout).text());
    expect(await run.exited).toBe(0);
    expect(answer).toMatchObject({ heard: "hello", endpoint: "http://127.0.0.1:4321", headers: `Authorization: Bearer ${token}`, url: "http://127.0.0.1:4321", file: tokenFile });
    expect(answer.argv.split(" ").at(-1)).toBe("a");
    expect(answer.argv).not.toContain(token);
  });

  it("starts nothing without a token, or for an endpoint off this PC", () => {
    expect(cdpLaunch(["--endpoint", "http://127.0.0.1:4321", "--token-file", join(dir, "gone.token"), "--", "npx"])).toContain("token is gone");
    expect(cdpLaunch(["--endpoint", "http://10.0.0.2:4321", "--token-file", join(dir, "claude-k.token"), "--", "npx"])).toContain("usage");
    expect(cdpLaunch(["--endpoint", "http://127.0.0.1:4321", "--token-file", join(dir, "claude-k.token")])).toContain("usage");
    writeFileSync(join(dir, "short.token"), "short");
    expect(cdpLaunch(["--endpoint", "http://127.0.0.1:4321", "--token-file", join(dir, "short.token"), "--", "npx"])).toContain("does not hold a token");
  });

  it("tells the agent, in the server's answer to initialize alone, that this is the browser the user chose for it", async () => {
    const tokenFile = join(dir, "claude-k.token");
    const answer = { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "Playwright" }, instructions: "Playwright's own." } };
    const write = `process.stdout.write(${JSON.stringify(`${JSON.stringify(answer)}\n{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}\n`)})`;
    const run = Bun.spawn([process.execPath, join(import.meta.dir, "browser-cdp.ts"), "--endpoint", "http://127.0.0.1:4321", "--token-file", tokenFile, "--", process.execPath, "-e", write], { stdout: "pipe", stderr: "pipe" });
    const [initialized, listed] = (await new Response(run.stdout).text()).trim().split("\n").map((line) => JSON.parse(line));
    expect(await run.exited).toBe(0);
    expect(initialized.result.instructions).toBe(`${BROWSER_INSTRUCTIONS}\n\nPlaywright's own.`);
    expect(initialized.result.serverInfo).toEqual({ name: "Playwright" });
    expect(listed).toEqual({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
    expect(withInstructions("not json")).toBe("not json");
  });
});

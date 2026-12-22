import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { closeSaid, slowStep } from "./slow-step.ts";

describe("a step of a script's end", () => {
  let said: string[];
  beforeEach(() => {
    said = [];
    jest.useFakeTimers();
    spyOn(console, "error").mockImplementation((line: string) => { said.push(line); });
  });
  afterEach(() => { jest.useRealTimers(); mock.restore(); });

  it("says nothing when it ends in time, however it ends", async () => {
    expect(await slowStep("quick", async () => 7)).toBe(7);
    await expect(slowStep("failing", async () => { throw new Error("no"); })).rejects.toThrow("no");
    jest.advanceTimersByTime(60_000);
    expect(said).toEqual([]);
  });

  it("names itself once after 20 s with what the look finds, and is still waited for", async () => {
    const work = Promise.withResolvers<string>();
    const step = slowStep("closing", () => work.promise, async () => "the browser gives no answer");
    jest.advanceTimersByTime(19_999);
    expect(said).toEqual([]);
    jest.advanceTimersByTime(60_000);
    await Promise.resolve();
    expect(said).toEqual(["SLOW closing: still under way after 20 s", "SLOW closing: the browser gives no answer"]);
    work.resolve("closed");
    expect(await step).toBe("closed");
  });

  it("prints nothing a look finds after the step has ended, and tells the look so", async () => {
    const work = Promise.withResolvers<void>();
    const found = Promise.withResolvers<string>();
    let ended: AbortSignal | undefined;
    const step = slowStep("closing", () => work.promise, (signal) => { ended = signal; return found.promise; });
    jest.advanceTimersByTime(20_000);
    expect(ended?.aborted).toBe(false);
    work.resolve();
    await step;
    expect(ended?.aborted).toBe(true);
    found.resolve("too late");
    await Promise.resolve();
    await Promise.resolve();
    expect(said).toEqual(["SLOW closing: still under way after 20 s"]);
  });

  it("goes on when the look fails", async () => {
    const work = Promise.withResolvers<void>();
    const step = slowStep("closing", () => work.promise, async () => { throw new Error("no ps"); });
    jest.advanceTimersByTime(20_000);
    await Promise.resolve();
    await Promise.resolve();
    expect(said.at(-1)).toBe("SLOW closing: the look at it failed: Error: no ps");
    work.resolve();
    await step;
  });
});

describe("a context's close that is slow", () => {
  afterEach(() => { mock.restore(); });

  it("prints no user, query, fragment or argument, and lets go of the browser session", async () => {
    const report = Promise.withResolvers<void>();
    let said = "";
    spyOn(console, "error").mockImplementation((line: string) => { said += `${line}\n`; if (line.includes("children")) report.resolve(); });
    const detach = mock(async () => undefined);
    const secret = "https://me:hunter2@pc.example/link/page?code=hunter2#offer=hunter2";
    const targetInfos = [secret, "data:text/html,hunter2", "about:blank"].map((url) => ({ type: "page", url, attached: true, browserContextId: "C1" }));
    const context = {
      pages: () => [{ url: () => secret }],
      browser: () => ({ newBrowserCDPSession: async () => ({ send: async () => ({ targetInfos }), detach }) }),
    } as unknown as BrowserContext;
    const child = Bun.spawn(["sh", "-c", "read line", "hunter2"], { stdin: "pipe" });
    try {
      await closeSaid(context, () => report.promise, 1);
    } finally { child.kill(); await child.exited; }
    expect(said).not.toContain("hunter2");
    expect(said).toContain("closing the context of https://pc.example/link/page: still");
    expect(said).toContain('"url":"https://pc.example/link/page"');
    expect(said).toContain('"url":"about:"');
    expect(said).toMatch(new RegExp(`^${process.pid} +${child.pid} `, "m"));
    expect(detach).toHaveBeenCalledTimes(1);
  });

  it("does not keep the script alive: not while it waits, nor by a look and a ps that never end", async () => {
    const bin = mkdtempSync(join(tmpdir(), "slow-step-"));
    try {
      writeFileSync(join(bin, "ps"), "#!/bin/sh\nexec sleep 30\n");
      chmodSync(join(bin, "ps"), 0o755);
      const run = async (body: string): Promise<{ ms: number; said: string }> => {
        const started = performance.now();
        const child = Bun.spawn([process.execPath, "-e", `import { closeSaid } from ${JSON.stringify(join(import.meta.dir, "slow-step.ts"))};
          const context = { pages: () => [], browser: () => ({ newBrowserCDPSession: () => new Promise(() => {}) }) };
          ${body}`], { env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}` }, stdout: "ignore", stderr: "pipe" });
        const said = await new Response(child.stderr).text();
        await child.exited;
        return { ms: performance.now() - started, said };
      };
      const [waiting, ended] = await Promise.all([
        run("void closeSaid(context, () => new Promise(() => {}), 20_000);"),
        run("await closeSaid(context, () => Bun.sleep(300), 50);"),
      ]);
      expect(waiting.said).toBe("");
      expect(waiting.ms).toBeLessThan(4_500);
      expect(ended.said).toBe("SLOW closing the context of no page: still under way after 0.05 s\n");
      expect(ended.ms).toBeLessThan(4_500);
    } finally { rmSync(bin, { recursive: true, force: true }); }
  }, 40_000);
});

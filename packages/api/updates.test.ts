import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNext } from "./index.ts";
import type { Runtime } from "./runtime.ts";
import { AgentUpdatesService, CHECK_MS, compareVersions, parseVersion, planOf, SPECS, updateEnv } from "./updates.ts";

const tempDirs: string[] = [];
const makeTemp = (): string => { const dir = mkdtempSync(join(tmpdir(), "ovis-updates-test-")); tempDirs.push(dir); return dir; };
afterEach(() => { for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const specOf = (id: string) => SPECS.find((spec) => spec.id === id)!;

const WINDOWS = process.platform === "win32";

/** Creates a stand-in CLI script whose `--version` reads a version file and whose `update` follows `mode`. */
function standIn(dir: string, name: string, initial: string, mode: "ok" | "noop" | "fail" | "prompt", next = "2.1.357"): { bin: string; versionFile: string; logFile: string } {
  const bin = join(dir, WINDOWS ? `${name}.cmd` : name), versionFile = join(dir, `${name}.version`), logFile = join(dir, `${name}.log`);
  writeFileSync(versionFile, `${initial}\n`);
  writeFileSync(logFile, "");
  if (WINDOWS) {
    const does = {
      ok: [`>"${versionFile}" echo ${next}`, `echo Updated to ${next}`, "exit /b 0"], noop: ["echo Already done", "exit /b 0"],
      fail: [">&2 echo \x1b[31mnetwork error\x1b[0m", ">&2 echo line 2", "exit /b 1"], prompt: ['<nul set /p "=Install anyways? "', "ping -n 31 127.0.0.1 >nul"],
    }[mode];
    writeFileSync(bin, ["@echo off", `>>"${logFile}" echo %~1`, `if "%~1"=="--version" (type "${versionFile}" & exit /b 0)`, ...does, ""].join("\r\n"));
    return { bin, versionFile, logFile };
  }
  const body = mode === "ok"
    ? `echo "${next}" > "${versionFile}"; echo "Updated to ${next}"; exit 0`
    : mode === "noop"
      ? `echo "Already done"; exit 0`
      : mode === "fail"
        ? `printf '\\033[31mnetwork error\\033[0m\\nline 2\\n' >&2; exit 1`
        : `printf 'Install anyways? '; sleep 30`;
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${logFile}"\nif [ "$1" = "--version" ]; then cat "${versionFile}"; exit 0; fi\n${body}\n`);
  chmodSync(bin, 0o755);
  return { bin, versionFile, logFile };
}

async function waitUntil(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 80; i++) { if (await check()) return; await Bun.sleep(25); }
  throw new Error("Timed out waiting for update state");
}

describe("parseVersion and compareVersions", () => {
  it("parses real CLI version strings and ignores invalid or 4-part versions", () => {
    expect(parseVersion("2.1.350 (Claude Code)")).toBe("2.1.350");
    expect(parseVersion("codex-cli 0.179.0")).toBe("0.179.0");
    expect(parseVersion("omp/18.8.7")).toBe("18.8.7");
    expect(parseVersion("v1.6.4")).toBe("1.6.4");
    expect(parseVersion("GitHub Copilot CLI 1.0.109.")).toBe("1.0.109");
    expect(parseVersion("1.2.3-beta.2+abc")).toBe("1.2.3-beta.2");
    expect(parseVersion("1.2.3.4")).toBeNull();
    expect(parseVersion("no version")).toBeNull();
  });

  it("compares numeric parts and prereleases accurately", () => {
    expect(compareVersions("2.1.9", "2.1.10")).toBeLessThan(0);
    expect(compareVersions("2.1.350", "2.1.357")).toBeLessThan(0);
    expect(compareVersions("2.1.357", "2.1.357")).toBe(0);
    expect(compareVersions("2.1.357", "2.1.350")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0);
  });
});

describe("planOf", () => {
  it("chooses runnable self-updates or copyable commands by installation kind and permissions", () => {
    expect(planOf(specOf("claude"), "2.1.350", "/home/u/.local/bin/claude", true, "linux")).toEqual({ runnable: true, args: ["update"] });
    expect(planOf(specOf("claude"), "2.1.350", "/usr/local/bin/claude", false, "linux")).toEqual({ runnable: false, why: "no_rights" });
    expect(planOf(specOf("claude"), "2.1.350", "/opt/homebrew/Caskroom/claude-code/2.1.350/claude", true, "darwin")).toEqual({ runnable: false, command: "brew upgrade --cask claude-code", why: "managed" });
    expect(planOf(specOf("claude"), "2.1.350", "C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_1\\claude.exe", true, "win32")).toEqual({ runnable: false, command: "winget upgrade --id Anthropic.ClaudeCode -e", why: "managed" });
    expect(planOf(specOf("codex"), "0.179.0", "/opt/homebrew/Caskroom/codex/0.179.0/codex", true, "darwin")).toEqual({ runnable: true, args: ["update"] });
    expect(planOf(specOf("codex"), "0.179.0", "/home/linuxbrew/.linuxbrew/Caskroom/codex/0.179.0/codex", true, "linux")).toEqual({ runnable: false, command: "brew upgrade --cask codex", why: "managed" });
    expect(planOf(specOf("codex"), "0.120.0", "/home/u/.nvm/lib/node_modules/@openai/codex/bin/codex", true, "linux")).toEqual({ runnable: false, command: "npm install -g @openai/codex@latest", why: "managed" });
    expect(planOf(specOf("codex"), "0.179.0", "/nix/store/abc-codex/bin/codex", true, "linux")).toEqual({ runnable: false, why: "managed" });
    expect(planOf(specOf("codex"), "0.179.0", "/home/u/.local/share/mise/installs/npm-openai-codex/0.179.0/bin/codex", true, "linux")).toEqual({ runnable: false, why: "managed" });
    expect(planOf(specOf("codex"), "0.179.0", "/home/u/.volta/tools/image/shared/volta-shim", true, "linux")).toEqual({ runnable: false, why: "managed" });
    expect(planOf(specOf("claude"), "2.1.350", "/home/u/.local/share/claude/bin/claude", true, "linux", "/home/u/.volta/bin/claude")).toEqual({ runnable: false, why: "managed" });
    expect(planOf(specOf("claude"), "2.1.350", "/home/u/.asdf/installs/claude/2.1.350/bin/claude", true, "linux")).toEqual({ runnable: false, why: "managed" });
    expect(SPECS.some((spec) => spec.id === "copilot")).toBe(false);
    expect(planOf(specOf("hermes"), "0.1.0", "/home/u/.local/bin/hermes", true, "linux")).toEqual({ runnable: false, command: "hermes update", why: "managed" });
    expect(planOf(specOf("agy"), "1.6.3", "/home/u/.local/bin/agy", true, "linux")).toEqual({ runnable: true, args: ["update"] });
  });

  it("leaves inherited Windows Path alone without adding a duplicate PATH key", () => {
    const winEnv = updateEnv("C:\\Users\\u\\AppData\\Local\\claude\\claude.exe", { platform: "win32", path: "C:\\Extra", env: { Path: "C:\\Windows\\System32" } });
    expect(winEnv["Path"]).toBe("C:\\Windows\\System32");
    expect("PATH" in winEnv).toBe(false);
    const linuxEnv = updateEnv("/home/u/.local/bin/claude", { platform: "linux", path: "/usr/bin", env: { PATH: "/bin" } });
    expect(linuxEnv["PATH"]).toBe("/home/u/.local/bin:/usr/bin");
  });
});

describe("AgentUpdatesService with stand-in executables", () => {
  it("checks releases without personal headers, caches for 6h, hides failed lookups, and runs stand-in updates cleanly", async () => {
    const dir = makeTemp();
    const claude = standIn(dir, "claude", "2.1.350 (Claude Code)", "ok", "2.1.357 (Claude Code)");
    const codex = standIn(dir, "codex", "codex-cli 0.178.0", "fail");
    const agy = standIn(dir, "agy", "1.6.4", "ok", "1.6.4");
    const opencode = standIn(dir, "opencode", "2.0.1", "prompt");
    const omp = standIn(dir, "omp", "omp/18.8.0", "noop");
    let now = 1_000_000, fetches = 0;
    const seenHeaders: Headers[] = [];
    const service = new AgentUpdatesService({
      now: () => now,
      platform: "linux",
      arch: "x64",
      channel: async () => "latest",
      writable: async (folder) => folder === dir,
      detect: async () => [
        { id: "claude", executable: claude.bin, version: "2.1.350 (Claude Code)" },
        { id: "codex", executable: codex.bin, version: "codex-cli 0.178.0" },
        { id: "agy", executable: agy.bin, version: "1.6.4" },
        { id: "opencode", executable: opencode.bin, version: "2.0.1" },
        { id: "omp", executable: omp.bin, version: "omp/18.8.0" },
      ],
      fetch: async (url, init) => {
        fetches += 1;
        seenHeaders.push(new Headers(init?.headers));
        if (url.includes("claude-code-releases/latest")) return new Response("2.1.357\n");
        if (url.includes("openai/codex/releases/latest")) return Response.json({ tag_name: "rust-v0.179.0" });
        if (url.includes("antigravity-cli-auto-updater")) return new Response(null, { status: 503 });
        if (url.includes("@opencode%2fcli")) return Response.json({ version: "2.1.0" });
        if (url.includes("pi-coding-agent")) return Response.json({ version: "18.9.0" });
        return new Response(null, { status: 404 });
      },
    });
    try {
      const first = await service.list(false);
      expect(first.updates.map(({ id, installed, latest }) => [id, installed, latest])).toEqual([
        ["claude", "2.1.350", "2.1.357"],
        ["codex", "0.178.0", "0.179.0"],
        ["opencode", "2.0.1", "2.1.0"],
        ["omp", "18.8.0", "18.9.0"],
      ]);
      // agy lookup returned 503 -> silently omitted; no personal headers sent
      for (const headers of seenHeaders) {
        expect(headers.get("authorization")).toBeNull();
        expect(headers.get("cookie")).toBeNull();
      }
      const afterFirst = fetches;
      // within 6h, list(false) uses cache without fetching again
      now += CHECK_MS - 1_000;
      await service.list(false);
      expect(fetches).toBe(afterFirst);

      // rejects arbitrary command text or unknown agents
      expect((await service.start("claude; rm -rf /")).status).toBe(404);

      // successful stand-in update transitions to done with new version
      const started = await service.start("claude");
      expect(started.status).toBe(202);
      await waitUntil(async () => (await service.list(false)).updates.find((u) => u.id === "claude")?.state === "done");
      const doneRow = (await service.list(false)).updates.find((u) => u.id === "claude")!;
      expect(doneRow.installed).toBe("2.1.357");
      expect(readFileSync(claude.logFile, "utf8").replaceAll("\r", "")).toContain("update\n--version");

      // failing stand-in update captures plain error and ANSI-stripped tail
      expect((await service.start("codex")).status).toBe(202);
      await waitUntil(async () => (await service.list(false)).updates.find((u) => u.id === "codex")?.state === "failed");
      const failedRow = (await service.list(false)).updates.find((u) => u.id === "codex")!;
      expect(failedRow.error).toBe("Update exited with code 1.");
      expect(failedRow.tail).toBe("network error\nline 2");

      // interactive prompt ("Install anyways?") is stopped cleanly
      expect((await service.start("opencode")).status).toBe(202);
      await waitUntil(async () => (await service.list(false)).updates.find((u) => u.id === "opencode")?.state === "failed");
      expect((await service.list(false)).updates.find((u) => u.id === "opencode")?.error).toBe("Stopped because the updater asked a question.");

      // exit 0 with unchanged version reports failure
      expect((await service.start("omp")).status).toBe(202);
      await waitUntil(async () => (await service.list(false)).updates.find((u) => u.id === "omp")?.state === "failed");
      expect((await service.list(false)).updates.find((u) => u.id === "omp")?.error).toBe("Finished, but the installed version did not change.");

      // fresh check clears finished rows
      now += 60_000;
      const refreshed = await service.list(true);
      expect(refreshed.updates.some((u) => u.id === "claude")).toBe(false);
    } finally {
      service.stop();
    }
  });

  it("refuses running non-writable installs without offering a failing command", async () => {
    const dir = makeTemp();
    const claude = standIn(dir, "claude", "2.1.350", "ok");
    const service = new AgentUpdatesService({
      writable: async () => false,
      detect: async () => [{ id: "claude", executable: claude.bin, version: "2.1.350" }],
      fetch: async () => new Response("2.1.357\n"),
    });
    try {
      const { updates } = await service.list(false);
      expect(updates).toEqual([{ id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357", why: "no_rights" }]);
      expect((await service.start("claude")).status).toBe(409);
      expect(readFileSync(claude.logFile, "utf8")).toBe("");
    } finally {
      service.stop();
    }
  });

  it("does not start two updaters when two start() calls race on a cold refresh", async () => {
    const dir = makeTemp();
    const claude = standIn(dir, "claude", "2.1.350", "ok");
    let runs = 0;
    const service = new AgentUpdatesService({
      writable: async () => true,
      detect: async () => [{ id: "claude", executable: claude.bin, version: "2.1.350" }],
      fetch: async () => { await Bun.sleep(20); return new Response("2.1.357\n"); },
      run: async (_exe, args) => {
        if (args[0] === "update") { runs += 1; await Bun.sleep(40); return { exitCode: 0, stdout: "", stderr: "" }; }
        return { exitCode: 0, stdout: "2.1.357", stderr: "" };
      },
    });
    try {
      const [a, b] = await Promise.all([service.start("claude"), service.start("claude")]);
      expect([a.status, b.status]).toEqual([202, 202]);
      await waitUntil(async () => (await service.list(false)).updates.find((u) => u.id === "claude")?.state === "done");
      expect(runs).toBe(1);
    } finally {
      service.stop();
    }
  });

  it("asks Hermes and standalone Qwen for --version anew even when host detect caches an unchanged launcher", async () => {
    const dir = makeTemp();
    const hermes = standIn(dir, "hermes", "0.2.0", "ok");
    const qwen = standIn(dir, "qwen", "0.21.0", "ok");
    const service = new AgentUpdatesService({
      writable: async () => true,
      // simulate host AgentDetector returning stale cached versions for unchanged launcher scripts
      detect: async () => [
        { id: "hermes", executable: hermes.bin, version: "0.1.0" },
        { id: "qwen", executable: qwen.bin, version: "0.20.0" },
      ],
      fetch: async (url) => url.includes("hermes-agent")
        ? Response.json({ tag_name: "v0.2.0" })
        : Response.json({ version: "0.21.0" }),
    });
    try {
      const { updates } = await service.list(true);
      expect(updates).toEqual([]);
    } finally {
      service.stop();
    }
  });

  it("clears a failed run once installed version changes or nothing newer remains", async () => {
    const dir = makeTemp();
    const claude = standIn(dir, "claude", "2.1.350", "fail");
    let detected = "2.1.350", release = "2.1.357", now = 1_000_000;
    const service = new AgentUpdatesService({
      now: () => now,
      writable: async () => true,
      detect: async () => [{ id: "claude", executable: claude.bin, version: detected }],
      fetch: async () => new Response(`${release}\n`),
    });
    try {
      await service.list(false);
      expect((await service.start("claude")).status).toBe(202);
      await waitUntil(async () => (await service.list(false)).updates[0]?.state === "failed");
      // manual partial update changes installed version: stale failure and old installed version must clear
      detected = "2.1.355";
      now += 60_000;
      const partial = (await service.list(true)).updates;
      expect(partial).toEqual([{ id: "claude", name: "Claude Code", installed: "2.1.355", latest: "2.1.357" }]);
      // fail again at 2.1.355, then update to current 2.1.357, then a newer 2.1.358 arrives without stale failure
      expect((await service.start("claude")).status).toBe(202);
      await waitUntil(async () => (await service.list(false)).updates[0]?.state === "failed");
      detected = "2.1.357";
      now += 60_000;
      expect((await service.list(true)).updates).toEqual([]);
      release = "2.1.358";
      now += 60_000;
      expect((await service.list(true)).updates).toEqual([{ id: "claude", name: "Claude Code", installed: "2.1.357", latest: "2.1.358" }]);
    } finally {
      service.stop();
    }
  });

  it("keeps the previous entry when a feed fails and retries sooner than 6 hours", async () => {
    const dir = makeTemp();
    const claude = standIn(dir, "claude", "2.1.350", "ok");
    let now = 1_000_000, failFeed = false, release = "2.1.357", fetches = 0;
    const service = new AgentUpdatesService({
      now: () => now,
      writable: async () => true,
      detect: async () => [{ id: "claude", executable: claude.bin, version: "2.1.350" }],
      fetch: async () => { fetches += 1; return failFeed ? new Response(null, { status: 503 }) : new Response(`${release}\n`); },
    });
    try {
      expect((await service.list(false)).updates).toHaveLength(1);
      failFeed = true;
      now += 60_000;
      const duringOutage = await service.list(true);
      expect(duringOutage.updates).toEqual([{ id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357" }]);
      // recovers and retries well before 6 hours
      failFeed = false;
      release = "2.1.358";
      now += 15 * 60_000;
      const stale = await service.list(false);
      expect(stale.stale).toBe(true);
      await waitUntil(async () => (await service.list(false)).updates[0]?.latest === "2.1.358");
      expect(fetches).toBeGreaterThanOrEqual(3);
    } finally {
      service.stop();
    }
  });

  it("reports a final Codex release as newer than a Codex prerelease", async () => {
    const dir = makeTemp();
    const codex = standIn(dir, "codex", "codex-cli 0.181.0-alpha.3", "ok");
    const service = new AgentUpdatesService({
      writable: async () => true,
      detect: async () => [{ id: "codex", executable: codex.bin, version: "0.181.0-alpha.3" }],
      fetch: async () => Response.json({ tag_name: "rust-v0.181.0" }),
    });
    try {
      const { updates } = await service.list(false);
      expect(updates).toEqual([{ id: "codex", name: "Codex", installed: "0.181.0-alpha.3", latest: "0.181.0" }]);
    } finally {
      service.stop();
    }
  });

  it("queues updates on the same PC as waiting and chains them on the server without client polling", async () => {
    const dir = makeTemp();
    const claude = standIn(dir, "claude", "2.1.350", "ok");
    const codex = standIn(dir, "codex", "0.178.0", "ok");
    const agy = standIn(dir, "agy", "1.6.3", "ok");
    let releaseClaude!: () => void, releaseCodex!: () => void;
    const claudeGate = new Promise<void>((r) => { releaseClaude = r; });
    const codexGate = new Promise<void>((r) => { releaseCodex = r; });
    const started: string[] = [];
    let active = 0, peak = 0;
    const service = new AgentUpdatesService({
      writable: async () => true,
      detect: async () => [
        { id: "claude", executable: claude.bin, version: "2.1.350" },
        { id: "codex", executable: codex.bin, version: "0.178.0" },
        { id: "agy", executable: agy.bin, version: "1.6.3" },
      ],
      fetch: async (url) => {
        if (url.includes("claude-code-releases")) return new Response("2.1.357\n");
        if (url.includes("openai/codex")) return Response.json({ tag_name: "rust-v0.179.0" });
        return Response.json({ version: "1.6.4" });
      },
      run: async (exe, args) => {
        const who = exe === claude.bin ? "claude" : exe === codex.bin ? "codex" : "agy";
        if (args[0] === "--version") return { exitCode: 0, stdout: who === "claude" ? "2.1.357" : who === "codex" ? "0.179.0" : "1.6.4", stderr: "" };
        started.push(who);
        active += 1;
        peak = Math.max(peak, active);
        try {
          if (who === "claude") { await claudeGate; return { exitCode: 0, stdout: "", stderr: "" }; }
          if (who === "codex") { await codexGate; return { exitCode: 1, stdout: "", stderr: "boom" }; }
          return { exitCode: 0, stdout: "", stderr: "" };
        } finally {
          active -= 1;
        }
      },
    });
    try {
      await service.list(false);
      // post all three ids at once: first runs, the others wait behind it
      const [r1, r2, r3] = await Promise.all([service.start("claude"), service.start("codex"), service.start("agy")]);
      expect([r1.status, r2.status, r3.status]).toEqual([202, 202, 202]);
      await Bun.sleep(40);
      expect(started).toEqual(["claude"]);
      const states = async () => Object.fromEntries((await service.list(false)).updates.map((u) => [u.id, u.state]));
      expect(await states()).toEqual({ claude: "running", codex: "waiting", agy: "waiting" });
      // posting a waiting id again does not enqueue it twice
      expect((await service.start("codex")).status).toBe(202);
      // release claude (succeeds) and codex (fails) without any extra start() calls: agy still runs afterwards
      releaseClaude();
      await waitUntil(async () => started.includes("codex"));
      expect(await states()).toEqual({ claude: "done", codex: "running", agy: "waiting" });
      releaseCodex();
      await waitUntil(async () => (await states())["agy"] === "done");
      expect(started).toEqual(["claude", "codex", "agy"]);
      expect(peak).toBe(1);
      expect(await states()).toEqual({ claude: "done", codex: "failed", agy: "done" });
    } finally {
      service.stop();
    }
  });

  it("refuses /v1/updates for watching devices in createNext", async () => {
    const runtime = {
      read: async () => ({ workspaces: [], tabs: [], panes: [] }),
      running: async () => ({ folder: "/", processes: [] }),
      screen: async () => "",
      type: async () => {},
      change: async () => null,
      connect: async () => ({ send() {}, close() {} }),
    } as unknown as Runtime;
    const next = createNext(runtime, null, null);
    try {
      const getWatch = await next.fetch(new Request("http://pc/v1/updates"), undefined, null, false);
      expect(getWatch?.status).toBe(403);
      const postWatch = await next.fetch(new Request("http://pc/v1/updates", { method: "POST", body: JSON.stringify({ agent: "claude" }) }), undefined, null, false);
      expect(postWatch?.status).toBe(403);
      const badPost = await next.fetch(new Request("http://pc/v1/updates", { method: "POST", body: JSON.stringify({}) }), undefined, null, true);
      expect(badPost?.status).toBe(400);
    } finally {
      await next.stop();
    }
  });
});

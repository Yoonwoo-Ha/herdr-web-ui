import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { assetsRoot, COMPILED, ENTRIES, entryCommand, ROOT, serverRoot, threadEntry, type EntryName } from "./entries.ts";
import { launcherAction } from "../herdr-host/windows-herdr-start.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { quietPort } from "../../../scripts/quiet-port.ts";

const root = join(import.meta.dir, "../../..");

// timeoutMs ends a run that should have exited and did not (an entry that started instead of printing its usage)
async function main(args: string[], extra: Record<string, string> = {}, timeoutMs?: number): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: Record<string, string | undefined> = { ...process.env, ...extra };
  delete env["OVIS_HC_MACHINE"];
  delete env["OVIS_HC_MACHINE_STATE"];
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "../../cli/main.ts"), ...args], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", ...(timeoutMs === undefined ? {} : { timeout: timeoutMs, killSignal: "SIGKILL" as const }) });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, stdout, stderr };
}

describe("server entries", () => {
  it("starts each entry from its own file when run from source", () => {
    expect(COMPILED).toBe(false);
    expect(ROOT).toBe(root);
    for (const name of Object.keys(ENTRIES) as EntryName[]) {
      const [runtime, file] = entryCommand(name);
      expect(runtime).toBe(process.execPath);
      expect(file).toBe(join(root, ENTRIES[name]));
      expect(existsSync(file)).toBe(true);
    }
    expect(entryCommand("serve", "/elsewhere")[1]).toBe(join("/elsewhere", "server", "index.ts"));
  });

  it("refuses an unknown entry with exit 2, naming every entry", async () => {
    const { code, stderr } = await main(["nosuch"]);
    expect(code).toBe(2);
    for (const name of Object.keys(ENTRIES)) expect(stderr).toContain(name);
    expect((await main([])).code).toBe(2);
  });

  it("prints the usage for -h or --help instead of running the entry, so serve exits without listening", () => withTempDir("ovis-entry-help-", async (dir) => {
    const port = quietPort();
    // were the entry to run, it would serve this throwaway state and home, and reach no herdr
    const isolated = { HOST: "127.0.0.1", PORT: String(port), HOME: dir, USERPROFILE: dir, OVIS_STATE_DIR: dir, HERDR_SOCKET: join(dir, "none.sock"), HERDR_SOCKET_PATH: join(dir, "none.sock") };
    for (const args of [["serve", "--help"], ["serve", "-h"], ["machine", "--help"]]) {
      const { code, stdout, stderr } = await main(args, isolated, 10_000);
      expect([args, code]).toEqual([args, 0]);
      expect(stdout).toContain("usage: ovis-server <");
      expect(stdout + stderr).not.toContain("Ovis listening");
    }
  }), 60_000);

  it("leaves -h and --help to the entries that answer them with their own usage", async () => {
    for (const help of ["--help", "-h"]) {
      const { code, stdout } = await main(["sdk", help]);
      expect([help, code]).toEqual([help, 0]);
      expect(stdout).toContain("Usage: ovis sdk <command> [arguments]");
    }
  });

  it("refuses an argument serve does not take, before it starts", async () => {
    await withTempDir("ovis-serve-argument-", async (dir) => {
      const isolated = { HOST: "127.0.0.1", PORT: "1", HOME: dir, USERPROFILE: dir, OVIS_STATE_DIR: dir, HERDR_SOCKET: join(dir, "none.sock"), HERDR_SOCKET_PATH: join(dir, "none.sock") };
      const { code, stdout, stderr } = await main(["serve", "--port", "8080"], isolated, 10_000);
      expect(code).toBe(2);
      expect(stderr).toContain("ovis-server serve: unknown argument --port");
      expect(stderr).toContain("usage: ovis-server <");
      expect(stdout).not.toContain("Ovis listening");
    });
  }, 30_000);

  it("runs the named entry, which refuses a machine start nothing asked for", async () => {
    const { code, stderr } = await main(["machine"]);
    expect(code).not.toBe(0);
    expect(stderr).toContain("machine-entry.ts runs only as machine-bridge.ts starts it");
  });

  it("keeps the supervisor's own code to what it runs: no other entry's", () => {
    // an update copies and runs a release's supervisor by what it imports (the updater tests' copySupervisor); a table
    // that imported every entry would pull the whole server, package.json included, into the supervisor
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const reached = [join(import.meta.dir, "../supervisor.ts")];
    for (const file of reached) {
      for (const { path } of transpiler.scanImports(readFileSync(file, "utf8"))) {
        const imported = join(dirname(file), path);
        if (path.startsWith(".") && !reached.includes(imported)) reached.push(imported);
      }
    }
    const names = reached.map((file) => file.slice(root.length + 1));
    expect(names).toContain("apps/host/platform/entries.ts");
    expect(names.filter((file) => !/\.(ts|mjs|js)$/.test(file))).toEqual([]);
    for (const entry of ["apps/host/index.ts", "apps/host/managed.ts", "apps/cli/plugin.ts"]) expect(names).not.toContain(entry);
  });

  it("starts each entry by its name in the compiled binary, never by a file", () => {
    for (const name of Object.keys(ENTRIES) as EntryName[]) expect(entryCommand(name, "/elsewhere", true)).toEqual([process.execPath, name]);
  });

  it("serves every entry the installers and Windows task name", () => {
    expect(Object.keys(ENTRIES).sort()).toEqual(["approval-hook", "codex-shell", "codex-view", "launch-plan", "machine", "managed", "plugin", "serve", "setup", "supervisor", "windows-launch"]);
  });

  it("roots the server in its checkout from source and in the binary's folder when compiled", () => {
    expect(serverRoot(false)).toBe(root);
    expect(serverRoot(true)).toBe(dirname(process.execPath));
    expect(assetsRoot({}, "/server")).toBe("/server");
    expect(assetsRoot({ OVIS_ASSETS: "/assets" }, "/server")).toBe("/assets");
    expect(assetsRoot({ OVIS_ASSETS: "" }, "/server")).toBe("/server");
  });

  it("starts a thread from its file at server/'s top from source, and from beside the one bundled module when compiled", () => {
    expect(threadEntry("file-worker.ts", false).href).toBe(pathToFileURL(join(root, "apps", "host", "file-worker.ts")).href);
    expect(existsSync(threadEntry("file-worker.ts", false))).toBe(true);
    expect(threadEntry("file-worker.ts", true).href).toBe(new URL("file-worker.ts", pathToFileURL(join(import.meta.dir, "entries.ts"))).href);
  });

  it("serves dist/ from OVIS_ASSETS when it is set", async () => withTempDir("ovis-assets-", async (assets) => {
    mkdirSync(join(assets, "dist"));
    writeFileSync(join(assets, "dist", "index.html"), "<html>assets fixture</html>");
    const probe = `const { serveStatic } = await import(${JSON.stringify(join(import.meta.dir, "../routes/static.ts"))});
      const answer = await serveStatic("/");
      process.stdout.write(await answer.text());`;
    const child = Bun.spawn([process.execPath, "-e", probe], { env: { ...process.env, OVIS_ASSETS: assets }, stdout: "pipe", stderr: "inherit" });
    expect(await new Response(child.stdout).text()).toContain("assets fixture");
    expect(await child.exited).toBe(0);
  }));

  it("runs the Windows desktop launcher file the scheduled task names, its first argument", async () => withTempDir("ovis-windows-launch-", async (dir) => {
    writeFileSync(join(dir, "launch.json"), JSON.stringify({ said: "launched" }));
    writeFileSync(join(dir, "start.ts"), `import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
process.stdout.write(JSON.parse(readFileSync(fileURLToPath(new URL("./launch.json", import.meta.url)), "utf8")).said);`);
    const { code, stdout } = await main(["windows-launch", join(dir, "start.ts")]);
    expect([code, stdout]).toEqual([0, "launched"]);
    expect((await main(["windows-launch"])).code).toBe(2);
  }));

  it("names the Windows task's program as from source, and the launcher entry only when compiled", () => {
    expect(launcherAction(false)).toEqual({ bun: process.execPath });
    expect(launcherAction(true)).toEqual({ bun: process.execPath, prefix: "windows-launch " });
  });
});

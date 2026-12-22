import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HC_GENERATION } from "../../../packages/hc/connection.ts";
import { HC_UPDATE_FIRST, MIN_HC_VERSION } from "../../../packages/protocol/hc-version.ts";
import { findHc } from "./discovery.ts";
import { adapterAddress } from "./pipe.ts";
import { readSavedRuntime, saveRuntime } from "./runtime-file.ts";
import { type CoreCheck, coreTooOld } from "./start-check.ts";

let cleanup = () => {};
/** what a test set in this process's environment, as it was before */
const replaced = new Map<string, string | undefined>();
function setEnv(name: string, value: string | undefined): void {
  if (!replaced.has(name)) replaced.set(name, process.env[name]);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
afterEach(() => {
  for (const [name, value] of replaced) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  replaced.clear();
  cleanup();
  cleanup = () => {};
});

const PORT = 7317;
/** a state folder whose saved choice is `runtime`, and a socket nothing listens on; short, as a socket's path must be */
function pc(runtime: "herdr" | "herdr-core"): { stateDir: string; port: number; socket: string } {
  const dir = mkdtempSync("/tmp/ovis-start-check-");
  setEnv("OVIS_RUNTIME", undefined);
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  const stateDir = join(dir, "state");
  mkdirSync(stateDir, { mode: 0o700 });
  saveRuntime(stateDir, PORT, { runtime, previous: null });
  return { stateDir, port: PORT, socket: join(dir, "core.sock") };
}
/**
 * A PC that has never saved a choice and has no trace of herdr: a home and a PATH of its own, where the choice is
 * herdr-core because a working one is found (`version`).
 */
function detecting(version: string): { stateDir: string; port: number; socket: string } & Pick<CoreCheck, "find"> {
  const at = pc("herdr");
  const home = join(at.stateDir, "..", "home"), bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  writeFileSync(join(bin, "herdr-core"), `#!/bin/sh\n[ "$1" = --version ] && echo 'hc ${version}'\n`, { mode: 0o700 });
  for (const name of Object.keys(process.env)) if (/^(HERDR|HC|OVIS|XDG)_/.test(name)) setEnv(name, undefined);
  setEnv("HOME", home);
  setEnv("PATH", "/usr/bin:/bin");
  return { ...at, port: PORT + 1, find: () => findHc({ home }) };
}
/** something listening at `path`, as a herdr or the server's own adapter does */
function listening(path: string): void {
  const listener = Bun.listen({ unix: path, socket: { data() {} } });
  const before = cleanup;
  cleanup = () => { listener.stop(true); before(); };
}
const installed = (version: string): Pick<CoreCheck, "find"> => ({ find: async () => ({ bin: "/stand-in/herdr-core", version }) });

/** a core that says hello as `version` and answers nothing after it; what it was asked, in order */
function core(socket: string, version: string): string[] {
  const asked: string[] = [];
  const listener = Bun.listen({ unix: socket, socket: { data(open, chunk) {
    if (asked.push(chunk.toString()) > 1) { open.end(); return; }
    open.write(`${JSON.stringify({ jsonrpc: "2.0", id: 0, result: { generation: HC_GENERATION, framed: true, version, core: { id: "c", name: "c" }, methods: [], features: [] } })}\n`);
  } } });
  const before = cleanup;
  cleanup = () => { listener.stop(true); before(); };
  return asked;
}

it.skipIf(process.platform === "win32")("names the herdr-core to update when the installed one is too old, and nothing when it is not", async () => {
  const at = pc("herdr-core");
  expect(await coreTooOld({ ...at, ...installed("0.1.17") })).toBe(HC_UPDATE_FIRST);
  expect(await coreTooOld({ ...at, ...installed(MIN_HC_VERSION) })).toBeNull();
  // none found: the server's own start says that, with where it looked
  expect(await coreTooOld({ ...at, find: async () => null })).toBeNull();
});

it.skipIf(process.platform === "win32")("asks the running core too, which an update of the file alone leaves as it was", async () => {
  const at = pc("herdr-core");
  const asked = core(at.socket, "0.1.17");
  expect(await coreTooOld({ ...at, ...installed(MIN_HC_VERSION) })).toBe(HC_UPDATE_FIRST);
  expect(asked).toHaveLength(1);
  expect(JSON.parse(asked[0]!)).toMatchObject({ method: "hello" });
});

it.skipIf(process.platform === "win32")("lets the update go on with a running core that is new enough, answering or not", async () => {
  const at = pc("herdr-core");
  core(at.socket, MIN_HC_VERSION);
  expect(await coreTooOld({ ...at, ...installed(MIN_HC_VERSION) })).toBeNull();
});

it.skipIf(process.platform === "win32")("looks for no herdr-core where Ovis serves herdr, and leaves the saved choice to the server", async () => {
  const at = pc("herdr");
  let looked = 0;
  expect(await coreTooOld({ ...at, find: async () => { looked++; return { bin: "/stand-in/herdr-core", version: "0.1.17" }; } })).toBeNull();
  expect(looked).toBe(0);
  const unsaved = { ...at, port: PORT + 1 };
  setEnv("OVIS_FIRST_RUNTIME", "herdr-core");
  await coreTooOld({ ...unsaved, ...installed(MIN_HC_VERSION) });
  expect(readSavedRuntime(unsaved.stateDir, unsaved.port)).toBeNull();
});

// the updater runs in the server under the Rust launcher, and that server has named its own adapter in HERDR_SOCKET
it.skipIf(process.platform === "win32")("takes its own adapter's socket for no herdr on the PC, under either name of the state folder", async () => {
  const at = detecting("0.1.17");
  expect(await coreTooOld(at)).toBe(HC_UPDATE_FIRST);
  listening(adapterAddress(at.stateDir));
  setEnv("HERDR_SOCKET", adapterAddress(at.stateDir));
  expect(await coreTooOld(at)).toBe(HC_UPDATE_FIRST);
  // a linked home: the server names the folder as it was given, the release's script by its real path
  const linked = join(at.stateDir, "..", "linked");
  symlinkSync(at.stateDir, linked);
  setEnv("HERDR_SOCKET", adapterAddress(linked));
  expect(await coreTooOld(at)).toBe(HC_UPDATE_FIRST);
});

it.skipIf(process.platform === "win32")("counts a person's own HERDR_SOCKET as herdr, one kept beside the adapter too", async () => {
  const at = detecting("0.1.17");
  for (const path of [join(at.stateDir, "..", "herdr.sock"), join(at.stateDir, "herdr.sock")]) {
    listening(path);
    setEnv("HERDR_SOCKET", path);
    expect(await coreTooOld(at)).toBeNull();
  }
});

it.skipIf(process.platform === "win32")("stops no update for a running core where no herdr-core this server may run is found: its start falls back to herdr", async () => {
  const at = pc("herdr-core");
  const asked = core(at.socket, "0.1.17");
  expect(await coreTooOld({ ...at, find: async () => null })).toBeNull();
  expect(asked).toEqual([]);
});

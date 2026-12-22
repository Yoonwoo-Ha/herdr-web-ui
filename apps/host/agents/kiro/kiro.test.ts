import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isKiroChatProcess, readKiroV3MessagesTail, resolveKiroTranscript } from "./kiro.ts";

const SESSION = "0a1b2c3d-1111-4222-8333-444455556666";
const ENDED_THREAD = "999999999";

let root: string;
let stop: (() => Promise<void>) | null = null;
beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "kiro-"))); });
afterEach(async () => {
  await stop?.();
  stop = null;
  fs.rmSync(root, { recursive: true, force: true });
});

/** A stand-in for Kiro's TUI with its `kiro-cli-chat acp` child, named so that its stat line holds ") ", and that child's session lock. */
async function kiro(...args: string[]): Promise<{ pid: number; argv: string[] }> {
  const tui = join(root, "kiro-cli", "tui.js");
  fs.mkdirSync(join(root, "kiro-cli"));
  fs.writeFileSync(tui, "(exec -a kiro-cli-chat /bin/bash acp) <&0 &\nwait\n");
  fs.writeFileSync(join(root, "acp"), "printf 'k) S 1 (x' > /proc/$$/comm\necho $$\nread -r _\n");
  const child = Bun.spawn(["/bin/bash", tui, ...args], { cwd: root, env: { HOME: root, PATH: "/usr/bin:/bin" }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  stop = async () => { await child.stdin.end(); await child.exited; };
  const { value } = await child.stdout.getReader().read();
  const acp = Number(new TextDecoder().decode(value));
  const sessions = join(root, ".kiro", "sessions", "cli");
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(join(sessions, `${SESSION}.jsonl`), "");
  fs.writeFileSync(join(sessions, `${SESSION}.lock`), JSON.stringify({ pid: acp, started_at: new Date(Date.now() + 1000).toISOString() }));
  return { pid: child.pid, argv: ["/bin/bash", tui] };
}

const resolved = (front: { pid: number; argv: string[] }) =>
  resolveKiroTranscript({ foreground_processes: [front] }).then((found) => found.session, (error: Error) => error.name);

/** Every list of `pid`'s threads also names `thread`. */
function listingThread(pid: number, thread: string) {
  const task = `/proc/${pid}/task`;
  const { readdirSync } = fs;
  const { readdir } = fsPromises;
  let seen = 0;
  const more = (path: unknown, listed: unknown) => path === task ? (seen++, [...listed as string[], thread]) : listed;
  const sync = spyOn(fs, "readdirSync").mockImplementation(((path: string, ...rest: []) => more(path, readdirSync(path, ...rest))) as never);
  const later = spyOn(fsPromises, "readdir").mockImplementation((async (path: string, ...rest: []) => more(path, await readdir(path, ...rest))) as never);
  return { seen: () => seen, [Symbol.dispose]() { sync.mockRestore(); later.mockRestore(); } };
}

describe.skipIf(process.platform !== "linux")("Kiro's session from its live processes", () => {
  it("is the one its TUI's acp child holds", async () => {
    expect(await resolved(await kiro())).toBe(SESSION);
  });

  it("is none when the live command line has an empty argument herdr did not name", async () => {
    expect(await resolved(await kiro(""))).toBe("ConversationUnavailable");
  });

  it("skips a thread that ended while the children were read", async () => {
    const front = await kiro();
    using threads = listingThread(front.pid, ENDED_THREAD);
    expect(await resolved(front)).toBe(SESSION);
    expect(threads.seen()).toBe(1);
  });

  it("is none when a thread's children cannot be read for another reason", async () => {
    const front = await kiro();
    using threads = listingThread(front.pid, `${front.pid}/stat`);
    expect(await resolved(front)).toBe("ConversationUnavailable");
    expect(threads.seen()).toBe(1);
  });
});

// Kiro CLI 3.13.0 on Linux, recorded 2026-12-22: `kiro-cli chat --v2` and `kiro-cli chat`, each from bash in a terminal of its own.
// The launcher and its TUI are the job in front; the engine is the TUI's child, in a session of its own.
const RUNTIME = "/home/u/.local/share/kiro-cli/runtime/3.13.0-e382adace71265a1";
const TUI = [`${RUNTIME}/bun`, "--no-env-file", "--config=/home/u/.local/share/kiro-cli/bunfig.toml", `${RUNTIME}/tui.js`];

it("takes Kiro 3.13's TUI, below its runtime's version, for the chat, and nothing else kept there", () => {
  for (const argv of [[...TUI, "chat", "--v2"], [...TUI, "--v2"], [...TUI, "chat"], TUI, ["/usr/bin/bun", "/home/u/.local/share/kiro-cli/tui.js", "chat"]]) expect([argv, isKiroChatProcess(argv)]).toEqual([argv, true]);
  for (const argv of [[...TUI, "login"], [`${RUNTIME}/bun`, `${RUNTIME}/kas/tui.js`], [`${RUNTIME}/bun`, "/home/u/kiro-cli/other/3.13.0/tui.js"],
    ["/home/u/.local/bin/kiro-cli", "acp", "--agent-engine=v2"]]) expect([argv, isKiroChatProcess(argv)]).toEqual([argv, false]);
});

describe.skipIf(process.platform !== "linux")("Kiro 3.13's session from its live processes", () => {
  const V3 = "sess_0a1b2c3d-1111-4222-8333-444455556666";
  /** Stand-ins with the recorded command lines: launcher, TUI and engine. Resolves to the first two and the engine's pid. */
  async function kiro313(engine: readonly [name: string, ...args: string[]]) {
    const runtime = join(root, "kiro-cli", "runtime", "3.13.0-e382adace71265a1"), tui = join(runtime, "tui.js");
    const script = engine[1]!.startsWith("/") ? engine[1]! : join(root, engine[1]!);
    fs.mkdirSync(runtime, { recursive: true });
    fs.mkdirSync(join(script, ".."), { recursive: true });
    fs.writeFileSync(join(root, "chat"), `/bin/bash ${tui} chat\n:\n`);
    fs.writeFileSync(tui, `(exec -a ${engine[0]} /bin/bash ${engine.slice(1).join(" ")}) <&0 &\necho $$\nwait\n`);
    fs.writeFileSync(script, "echo $$\nread -r _\n");
    const launcher = Bun.spawn(["/bin/bash", "-c", "exec -a kiro-cli /bin/bash chat"], { cwd: root, env: { HOME: root, PATH: "/usr/bin:/bin" }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    stop = async () => { await launcher.stdin.end(); await launcher.exited; };
    let told = "";
    for await (const chunk of launcher.stdout) if ((told += new TextDecoder().decode(chunk)).split("\n").length > 2) break;
    const pids = told.trim().split("\n").map(Number);
    const parentOf = (pid: number) => Number(fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[1]);
    const tuiPid = pids.find((pid) => parentOf(pid) === launcher.pid)!;
    return { launcher: { pid: launcher.pid, argv: ["kiro-cli", "chat"] }, tui: { pid: tuiPid, argv: ["/bin/bash", tui, "chat"] }, engine: pids.find((pid) => pid !== tuiPid)! };
  }
  const soon = () => new Date(Date.now() + 1000).toISOString();

  it("is the one its V2 engine, `kiro-cli acp`, holds, with the TUI listed (herdr) and with the launcher alone (herdr-core)", async () => {
    const { launcher, tui, engine } = await kiro313(["kiro-cli", "acp", "--agent-engine=v2"]);
    const sessions = join(root, ".kiro", "sessions", "cli");
    fs.mkdirSync(sessions, { recursive: true });
    fs.writeFileSync(join(sessions, `${SESSION}.jsonl`), "");
    fs.writeFileSync(join(sessions, `${SESSION}.lock`), JSON.stringify({ pid: engine, started_at: soon() }));
    const found = (fronts: { pid: number; argv: string[] }[]) => resolveKiroTranscript({ foreground_processes: fronts }).then(({ session }) => session, (error: Error) => error.name);
    expect([await found([launcher, tui]), await found([launcher])]).toEqual([SESSION, SESSION]);
    // held by the TUI, not its engine: no session of that engine's
    fs.writeFileSync(join(sessions, `${SESSION}.lock`), JSON.stringify({ pid: tui.pid, started_at: soon() }));
    expect([await found([launcher, tui]), await found([launcher])]).toEqual(["ConversationUnavailable", "ConversationUnavailable"]);
  });

  it("is the one its V3 engine leases, listed either way", async () => {
    const { launcher, tui, engine } = await kiro313(["node", join(root, "kas/node_modules/@kiro/agent/dist/server/acp-server.js"), "--transport=stdio"]);
    const folder = join(root, ".kiro", "sessions", "work", V3);
    fs.mkdirSync(folder, { recursive: true });
    fs.mkdirSync(join(root, ".kiro", "session-leases"));
    fs.writeFileSync(join(folder, "messages.jsonl"), "{}\n");
    fs.writeFileSync(join(root, ".kiro", "session-leases", `${V3}.lease`), JSON.stringify({ pid: engine, parentPid: tui.pid, acquiredAt: soon() }));
    for (const fronts of [[launcher, tui], [launcher]]) expect((await readKiroV3MessagesTail({ foreground_processes: fronts }))?.path).toBe(join(folder, "messages.jsonl"));
  });
});

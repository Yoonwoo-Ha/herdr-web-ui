import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveKiroTranscript } from "./kiro.ts";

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

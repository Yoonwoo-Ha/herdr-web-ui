import { afterAll, beforeEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { ownRecord } from "./owner.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "muse-owner-")));
let home = "", made = 0;
const child = Bun.spawn(["sleep", "60"]), pane = { processes: [{ pid: child.pid, argv: ["muse"] }] };
afterAll(() => { child.kill(); rmSync(root, { recursive: true, force: true }); });
beforeEach(() => { home = join(root, String(++made)); mkdirSync(join(home, "runtime", "muse", "sessions"), { recursive: true }); });

const line = (type: string): string => `${JSON.stringify({ payload_type: type, payload: {} })}\n`;
const OPENED = line("runtime.session.metadata"), SIDE = line("session.side.started"), LEFT = line("session.end"), AGAIN = line("session.resumed");
/** A conversation that began now, in the folder of its day; without `lines` nothing is written in it. */
function session(lines: string | null, { pid = child.pid, host = hostname() } = {}): { id: string; record: string; list: () => void } {
  const now = new Date(), id = `${Date.now().toString(16).padStart(12, "0").replace(/^(.{8})/, "$1-")}-7000-8000-${String(++made).padStart(12, "0")}`;
  const folder = join(home, "sessions", String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0"), id), record = join(folder, "session.jsonl");
  mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, ".session.lock"), `pid=${pid}\nhost=${host}\n`);
  if (lines !== null) writeFileSync(record, lines);
  return { id, record, list: () => { writeFileSync(join(home, "runtime", "muse", "sessions", "one.json"), JSON.stringify({ session_id: id, process_generation_hint: `pid=${pid}` })); } };
}

it.skipIf(process.platform === "win32")("knows the conversation of a pane before a word is in it, by what Muse lists", async () => {
  expect(await ownRecord(pane, [home], true)).toBeUndefined();
  session(null).list();
  const begun = session(null); begun.list();
  expect(await ownRecord(pane, [home], true)).toEqual({ begun: begun.record });
  writeFileSync(begun.record, OPENED);
  expect(await ownRecord(pane, [home], true)).toBe(begun.record);
});

it.skipIf(process.platform === "win32")("goes by the locks where the list stayed behind, as somebody went back to an earlier message", async () => {
  const before = session(OPENED + LEFT), after = session(OPENED); before.list();
  expect(await ownRecord(pane, [home], true)).toBe(after.record);
  // gone on with later: it is open again, and two are
  writeFileSync(before.record, OPENED + LEFT + AGAIN);
  expect(await ownRecord(pane, [home], true)).toBe(before.record);
  rmSync(join(home, "runtime"), { recursive: true });
  expect(await ownRecord(pane, [home], true)).toBeNull();
});

it.skipIf(process.platform === "win32")("stays with the conversation that a side chat is beside", async () => {
  const main = session(OPENED); session(SIDE + OPENED);
  expect(await ownRecord(pane, [home], true)).toBe(main.record);
});

it.skipIf(process.platform === "win32")("takes no conversation of another process or PC, and none for a list of the past", async () => {
  session(OPENED, { pid: child.pid + 1 }); session(OPENED, { host: "elsewhere" });
  expect(await ownRecord(pane, [home], true)).toBeUndefined();
  const own = session(OPENED); own.list();
  expect(await ownRecord(pane, [home], true)).toBe(own.record);
  expect(await ownRecord({ ...pane, past: true }, [home])).toBeUndefined();
});

it.skipIf(process.platform === "win32")("holds no lock for its own where nobody can tell since when a process runs", async () => {
  session(OPENED, { pid: 999_999_999 }).list();
  expect(await ownRecord({ processes: [{ pid: 999_999_999, argv: ["muse"] }] }, [home], true)).toBeUndefined();
});

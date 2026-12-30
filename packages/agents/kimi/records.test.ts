import { afterAll, beforeAll, expect, it, setSystemTime } from "bun:test";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Running } from "../agent.ts";
import { groupOf, records } from "./records.ts";

const recorded = (name: string): string => readFileSync(new URL(`recordings/2.11.1-${name}.jsonl`, import.meta.url), "utf8");
const root = realpathSync(mkdtempSync(join(tmpdir(), "kimi-"))), home = join(root, ".kimi-code"), shop = join(root, "shop");
mkdirSync(shop);
const children: ReturnType<typeof Bun.spawn>[] = [], names = ["HOME", "USERPROFILE", "KIMI_CODE_HOME"], before = names.map((name) => process.env[name]);
// macOS shows of its own programs, as of Kimi, no surroundings: then it is looked for in the usual place
beforeAll(() => { delete process.env["KIMI_CODE_HOME"]; Object.assign(process.env, { HOME: root, USERPROFILE: root }); });
afterAll(() => {
  for (const [at, name] of names.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
  for (const child of children) child.kill();
  rmSync(root, { recursive: true, force: true });
});

let made = 0;
/** A conversation, and its log. */
const session = (lines: string | null = "{}\n", folder = shop): { id: string; at: string; log: string } => {
  const id = `session_${++made}`, at = join(home, "sessions", groupOf(folder), id), log = join(at, "agents", "main", "wire.jsonl");
  mkdirSync(join(at, "agents", "main"), { recursive: true });
  mkdirSync(join(at, "presence"));
  if (lines !== null) writeFileSync(log, lines);
  return { id, at, log };
};
const lines = (...all: object[]): string => all.map((line) => `${JSON.stringify(line)}\n`).join("");
const program = (command = ["sleep", "60"]): number => { const child = Bun.spawn(command, { env: { ...process.env } }); children.push(child); return child.pid; };
const mark = (at: string, pid: number, startedAt = Date.now()): string => { const path = join(at, "presence", `${pid}-1b.json`); writeFileSync(path, JSON.stringify({ pid, hostname: "desk", startedAt })); return path; };
const pane = (pid: number, folder = shop): Running => ({ folder, processes: [{ pid, argv: ["kimi-code"] }], session: null });

const said = (turnId: number, text: string): object[] => [{ type: "turn.prompt", turnId, time: 1 }, { type: "context.append_message", message: { role: "user", content: [{ type: "text", text }], origin: { kind: "user" } }, time: 1 }];
const wants = (id: string, command: string): object => ({ type: "interaction.request", kind: "approval", id, time: 2, request: { toolCallId: `call_${id}`, toolName: "Bash", display: { kind: "command", command, cwd: "/shop" } } });
const allowed = (id: string): object => ({ type: "interaction.resolved", id, time: 3 });

it("names the folder of a project as Kimi does", () => {
  expect(groupOf("/home/sam/shop")).toBe("wd_shop_6807da554af5");
  expect(groupOf("/home/sam/shop/")).toBe(groupOf("/home/sam/shop"));
  expect(groupOf("/home/sam/My Shop!")).toStartWith("wd_my-shop_");
  expect(groupOf("/home/sam/가게")).toStartWith("wd_workspace_");
});

it.skipIf(process.platform === "win32")("proves the conversation of a pane by the mark of its program, and follows it", async () => {
  const pid = program(), one = session(), other = session();
  await Bun.sleep(50);
  expect(await records.own!(pane(pid), [])).toBeUndefined();
  const first = mark(one.at, pid);
  expect(await records.own!(pane(pid), [], true)).toBe(one.log);
  const next = mark(other.at, pid);
  rmSync(first);
  expect(await records.own!(pane(pid), [])).toBe(other.log);
  mark(one.at, pid);
  expect(await records.own!(pane(pid), [], true)).toEqual({ among: expect.arrayContaining([one.log, other.log]) });
  rmSync(next);
  expect((await records.of(pane(pid)))[0]).toBe(one.log);
});

it.skipIf(process.platform === "win32")("knows a conversation that has said nothing yet, and a program that goes on as a child", async () => {
  const parent = program(["sh", "-c", "sleep 60 & echo $!; wait"]), out = children.at(-1)!.stdout as ReadableStream<Uint8Array>;
  const child = Number(new TextDecoder().decode((await out.getReader().read()).value)), none = session(null);
  mark(none.at, child);
  // the end of the one above does not end it
  try { expect(await records.own!(pane(parent), [], true)).toEqual({ begun: none.log }); } finally { process.kill(child); }
});

it.skipIf(process.platform === "win32")("takes no mark that a program left which had the same number before", async () => {
  const pid = program(), old = session();
  mark(old.at, pid, Date.now() - 3_600_000);
  expect(await records.own!(pane(pid), [], true)).toBeUndefined();
});

it("ranks the conversation that 2.8 has locked first, wherever it was begun", async () => {
  const folder = join(root, "yard");
  mkdirSync(folder);
  const pid = program(), locked = session(), newer = session("{}\n", folder);
  mkdirSync(join(home, "locks", "sessions"), { recursive: true });
  writeFileSync(join(home, "locks", "sessions", `${locked.id}.lock`), JSON.stringify({ pid }));
  await Bun.sleep(50);
  expect(await records.of(pane(pid, folder))).toEqual([locked.log, newer.log]);
});

it("shows what waits for somebody's word until they have given it, with the helpers' own", async () => {
  const { at, log } = session(lines(...said(0, "Clean up"), wants("a", "rm -rf dist"))), helper = join(at, "agents", "agent-0", "wire.jsonl");
  const page = (await records.read(log))!, ask = page.entries.at(-1)!;
  expect(page.entries).toMatchObject([{ text: "Clean up" }, { type: "tool", name: "Bash", summary: "rm -rf dist", ok: null }]);
  expect(await records.detail(log, ask.id)).toMatchObject({ given: { command: "rm -rf dist", cwd: "/shop" }, answer: null, call: "call_a" });
  expect((await records.read(log, { after: page.after }))!.entries).toMatchObject([{ id: ask.id }]);
  mkdirSync(join(at, "agents", "agent-0"));
  writeFileSync(helper, lines(...said(0, "Look"), wants("b", "ls")));
  // another one asks: whoever has read on begins anew
  expect(await records.read(log, { after: page.after })).toBeNull();
  const both = (await records.read(log))!;
  expect(both.entries.slice(1)).toMatchObject([{ id: ask.id }, { id: expect.stringMatching(/^agent-0\/\d+\.0$/), summary: "ls" }]);
  expect(await records.helper!(log, "agent-0")).toBe(helper);
  expect(await records.helper!(log, "../main")).toBeNull();
  appendFileSync(helper, lines(allowed("b")));
  appendFileSync(log, lines(allowed("a")));
  expect(await records.read(log, { after: both.after })).toBeNull();
  expect((await records.read(log))!.entries).toHaveLength(1);
});

it("tells the ask of a recorded conversation as its own, in whatever folder it lies", async () => {
  const page = (await records.read(new URL("recordings/2.11.1-asks.jsonl", import.meta.url).pathname))!;
  expect(page.entries.at(-1)).toMatchObject({ id: expect.stringMatching(/^\d+\.0$/), name: "Bash", summary: "Test and clean up", ok: null });
});

it("takes back the turns that `/undo` took out, also from who has read them", async () => {
  const { log } = session(lines(...said(0, "One"), ...said(1, "Two"), ...said(2, "Three")));
  const { after } = (await records.read(log))!;
  appendFileSync(log, lines({ type: "context.undone", fromTurnId: 1, time: 4 }));
  expect(await records.read(log, { after })).toBeNull();
  expect((await records.read(log))!.entries).toMatchObject([{ text: "One" }]);
  appendFileSync(log, lines(...said(3, "Four")));
  expect((await records.read(log))!.entries).toMatchObject([{ text: "One" }, { text: "Four" }]);
});

it("keeps the plan of Plan mode out of the files that a turn changed", async () => {
  const entries = (await records.read(new URL("recordings/2.11.1-talk.jsonl", import.meta.url).pathname, { files: true }))!.entries;
  expect(entries.filter((entry) => entry.type === "files")).toMatchObject([{ changed: ["/home/sam/shop/price.ts"] }]);
  expect(recorded("talk")).toContain("/plans/");
});

it("finds a picture beside the conversation, and no other file", async () => {
  const picture = (id: string): object => ({ type: "context.append_message", message: { role: "user", content: [{ type: "text", text: "Look" }, { type: "image_url", imageUrl: { url: `kimi-file://${id}` } }], origin: { kind: "user" } }, time: 1 });
  const { at, log } = session(lines(picture("f_1a"), picture("f_2b"), picture("../../state")));
  mkdirSync(join(at, "media"));
  writeFileSync(join(at, "media", "f_1a.png"), "png");
  writeFileSync(join(at, "media", "f_2b.html"), "html");
  const [one, two, three] = (await records.read(log))!.entries.map(({ id }) => id);
  expect(await records.picture!(log, one!, 0)).toEqual({ type: "image/png", data: Buffer.from("png").toString("base64") });
  expect(await records.picture!(log, two!, 0)).toBeNull();
  expect(await records.picture!(log, three!, 0)).toBeNull();
});

it("tells of a conversation how to go on with it, and none of a helper or of one put away", async () => {
  const { id, at, log } = session();
  const state = (more: object): void => { writeFileSync(join(at, "state.json"), JSON.stringify({ id, cwd: shop, title: "Parcels", ...more })); };
  state({});
  expect(await records.about!(log)).toMatchObject({ resume: id, folder: shop, title: "Parcels" });
  mkdirSync(join(at, "agents", "agent-0"));
  copyFileSync(log, join(at, "agents", "agent-0", "wire.jsonl"));
  expect(readdirSync(join(at, "agents"))).toHaveLength(2);
  expect(await records.about!(join(at, "agents", "agent-0", "wire.jsonl"))).toBeNull();
  const away = session();
  writeFileSync(join(away.at, "state.json"), JSON.stringify({ id: away.id, cwd: shop, title: "Old", archived: true }));
  expect(await records.about!(away.log)).toBeNull();
});

it.skipIf(process.platform === "win32")("offers no conversation that ended before the program began, whose first words may be the same, but in a list of the past", async () => {
  const folder = join(root, "again"), old = session("{}\n", folder), hour = Date.now() / 1_000 - 3_600;
  utimesSync(old.log, hour, hour);
  const pid = program(), young = session("{}\n", folder);
  expect(await records.of(pane(pid, folder))).toEqual([young.log]);
  // its own mark says that somebody went back to it
  mark(old.at, pid);
  await Bun.sleep(2_100);
  expect((await records.of(pane(pid, folder)))[0]).toBe(old.log);
  expect((await records.of({ ...pane(pid, folder), past: true })).toSorted()).toEqual([old.log, young.log].toSorted());
});

it.skipIf(process.platform === "win32")("asks again after a while whether a mark is still of its process, whose number another one may have by now", async () => {
  const pid = program(), one = session(), path = mark(one.at, pid);
  expect(await records.own!(pane(pid), [], true)).toBe(one.log);
  writeFileSync(path, JSON.stringify({ pid, hostname: "desk", startedAt: Date.now() - 3_600_000 }));
  expect(await records.own!(pane(pid), [])).toBe(one.log);
  setSystemTime(Date.now() + 11_000);
  try { expect(await records.own!(pane(pid), [])).toBeUndefined(); } finally { setSystemTime(); }
});

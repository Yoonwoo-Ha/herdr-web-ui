import { afterAll, beforeAll, expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Json } from "../jsonl.ts";
import { modelsIn } from "./models.ts";
import { records } from "./records.ts";

const TALK = join(import.meta.dir, "recordings", "0.23.4-talk.jsonl");
const names = ["HOME", "USERPROFILE", "GJC_CODING_AGENT_DIR", "PI_CODING_AGENT_DIR", "GJC_CONFIG_DIR", "PI_CONFIG_DIR", "XDG_DATA_HOME"], before = names.map((name) => [name, process.env[name]] as const);
let home: string, shop: string;
beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "gjc-")));
  for (const name of names) delete process.env[name];
  process.env["HOME"] = process.env["USERPROFILE"] = home;
  mkdirSync(shop = join(home, "shop"));
});
afterAll(() => {
  for (const [name, value] of before) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  rmSync(home, { recursive: true });
});

const lines = (...all: Json[]): string => all.map((line) => `${JSON.stringify(line)}\n`).join("");
const put = (path: string, text: string): string => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };
const session = (id: string, folder: string, more: Json = {}): Json => ({ type: "session", version: 5, id, timestamp: "2026-12-30T03:00:00.000Z", cwd: folder, ...more });
const said = (id: string, parentId: string | null, text: string): Json => ({ type: "message", id, parentId, timestamp: "2026-12-30T03:00:01.000Z", message: { role: "user", content: [{ type: "text", text }], attribution: "user" } });
/** The start of this very process, as gjc writes it. */
const birth = async (): Promise<string> => process.platform === "linux" ? `linux:${/^.*\) (?:\S+ ){19}(\d+)/s.exec(readFileSync("/proc/self/stat", "utf8"))![1]}`
  : `darwin:${Date.parse(`${(await Bun.$`/bin/ps -o lstart= -p ${process.pid}`.env({ LC_ALL: "C", TZ: "UTC" }).text()).trim()} UTC`) / 1_000}:5`;
const running = () => ({ folder: shop, processes: [{ pid: process.pid, argv: ["gjc"] }], session: null });

it.skipIf(process.platform === "win32")("takes the conversation that gjc notes this process has open, and no other one of the folder", async () => {
  const notes = join(home, ".gjc", "runtime", "session-owners"), store = join(home, ".gjc", "agent", "sessions", "v2-a"), at = (id: string): string => join(store, `2026-12-30T03-00-00-000Z_${id}.jsonl`);
  const note = (id: string, processIncarnation: string, path = ""): void => { put(join(notes, `${id}.owner.json`), JSON.stringify({ v: 1, sessionId: id, pid: process.pid, processIncarnation, surface: "terminal" })); put(join(notes, `${id}.session-owner`), path); };
  const mine = put(at("mine"), lines(session("mine", shop))), start = await birth();
  put(at("other"), lines(session("other", shop)));
  expect(await records.own!(running(), [])).toBeUndefined();
  // of a process that had the same number before
  note("other", start.replace(/\d+/, "1"));
  expect(await records.own!(running(), [])).toBeUndefined();
  note("mine", start);
  expect(await records.own!(running(), [])).toBe(mine);
  // one in a store of its own is known by what the lock says
  const apart = put(join(home, "apart", "2026-12-30T03-00-00-000Z_mine.jsonl"), lines(session("mine", shop)));
  note("mine", start, apart);
  expect(await records.own!(running(), [])).toBe(apart);
  note("new", start);
  expect(await records.own!(running(), [])).toBeNull();
  rmSync(join(notes, "mine.owner.json"));
  expect(await records.own!(running(), [])).toMatchObject({ begun: expect.stringMatching(/Z_new\.jsonl$/) });
});

it("lists the earlier conversations of a folder by a sum of its path, and by its last name", async () => {
  // as gjc 0.23.4 names it for this very path
  const sums = new Bun.CryptoHasher("sha256").update(`gjc-managed-session-scope\0identity-v1\0${process.platform === "win32" ? "win32" : "posix"}\0${shop}`).digest(), bits = [...sums].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  const scope = `v2-${bits.padEnd(260, "0").match(/.{5}/g)!.map((five) => "abcdefghijklmnopqrstuvwxyz234567"[parseInt(five, 2)]).join("")}`;
  const path = put(join(home, ".gjc", "agent", "sessions", scope, "2026-12-30T04-00-00-000Z_here.jsonl"), lines(session("here", shop, { title: "Bread" }), said("a", null, "Sell more bread")));
  put(join(home, ".gjc", "agent", "sessions", "v2-b", "2026-12-30T04-00-00-000Z_there.jsonl"), lines(session("there", home)));
  expect(await records.of({ folder: shop, processes: [], session: null, past: true })).toEqual([path]);
  expect(await records.about(path)).toMatchObject({ resume: "here", folder: shop, title: "Bread" });
  appendFileSync(path, lines({ type: "header_patch", patch: { starred: true } }, { type: "header_patch", patch: { title: "Bread and butter", titleSource: "user" } }));
  expect((await records.about(path))?.title).toBe("Bread and butter");
});

it("follows what it started: helpers with conversations of their own, monitors, and what it is woken by", async () => {
  const work = await records.work!(TALK, true);
  expect(work.tasks().map(({ title, kind, state }) => [title, kind, state])).toEqual([["Persistent clock", "monitor", "runs"], ["Ticks of the clock", "monitor", "done"], ["Look at the readme", "helper", "done"], ["Count the prices", "helper", "done"]]);
  expect(work.plan.map(({ title, state }) => [title, state])).toEqual([["Add the page", "done"], ["Test the page", "done"]]);
  // nobody waits for a monitor that is to stay, and it goes on by itself each morning
  expect([work.goesOn(), work.rings()]).toEqual([{ over: true }, true]);
  const path = put(join(home, "talk.jsonl"), lines(session("talk", shop))), helper = put(join(home, "talk", "0-Look.jsonl"), lines(session("x", shop)));
  expect([await records.helper!(path, "0-Look"), await records.helper!(path, "bg_1"), await records.helper!(path, "../talk")]).toEqual([helper, null, null]);
});

it("tells what the person said as they did, and nothing that gjc said in their place", async () => {
  const entries = (await records.read(TALK))!.entries, words = entries.flatMap((entry) => entry.type === "user" ? [entry.text] : []);
  expect(words).toContain("/skill:bake two loaves");
  expect(words).toContain("! echo shell-ran");
  expect(words).toContain("$ print(1+1)");
  expect(entries.filter(({ type }) => type === "note")).toMatchObject([
    { of: "task", title: "1-Count", text: "Task completed; output stored in agent://1-Count (1 lines, 60 bytes)." }, { of: "task", title: "0-Look" }, { title: "Ticks of the clock", text: "tick" }, { title: "Persistent clock", text: "tock" },
    { of: "output", text: "shell-ran" }, { of: "output", text: "2" }, { of: "stop", text: "Operation aborted" },
  ]);
  const path = put(join(home, "words.jsonl"), lines(session("w", shop), said("a", null, "\u200b$5 is a price"), { ...said("b", "a", ""), message: { role: "user", attribution: "agent", content: "<system-reminder>\nGo on.\n</system-reminder>" } }));
  expect((await records.read(path))!.entries).toMatchObject([{ type: "user", text: "$5 is a price" }]);
});

it("leaves out what somebody went back from, also where its own lines come first", async () => {
  const mark = (id: string, parentId: string | null, customType = "workflow-intent-diff"): Json => ({ type: "custom", customType, data: {}, id, parentId, timestamp: "2026-12-30T03:00:02.000Z" });
  const shown = async (...more: Json[]): Promise<string[]> => (await records.read(put(join(home, `${crypto.randomUUID()}.jsonl`), lines(session("t", shop), mark("m1", null), said("a", "m1", "One"), mark("m2", "a"), said("b", "m2", "Two"), ...more))))!.entries.flatMap((entry) => "text" in entry ? [entry.text] : []);
  expect(await shown(mark("m3", "b"), said("c", "m3", "Three"))).toEqual(["One", "Two", "Three"]);
  expect(await shown(mark("m3", "a"), said("c", "m3", "Three"))).toEqual(["One", "Three"]);
});

it("reads its models from what it prints", () => {
  const told = ["Canonical models", "canonical  selected  variants  context  max-out", "stub  stub/stub  1  200K  64K", "", "Provider models", "provider  model    context  max-out  thinking                       images", "stub      stub     200K     64K      -                              yes   ", "stub      thinker  200K     64K      minimal,low,medium,high,xhigh  no    "];
  expect(modelsIn(told)).toEqual([{ id: "stub/stub", name: "stub", usual: null, efforts: [] }, { id: "stub/thinker", name: "thinker", usual: null, efforts: ["off", "minimal", "low", "medium", "high", "xhigh"] }]);
  expect(modelsIn(["No models available"])).toEqual([]);
});

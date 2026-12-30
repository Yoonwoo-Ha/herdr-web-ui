import { afterEach, expect, it, setSystemTime } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Chats } from "./chats.ts";
import { type Handed, Hands, newsIn, HAND_ON, TOOL, Work } from "./hands.ts";
import type { Runtime } from "./runtime.ts";

const open: string[] = [];
afterEach(() => { for (const all of open.splice(0)) rmSync(all, { recursive: true, force: true }); });
/** Collie with one agent after the other, whose terminals the test moves. */
function there() {
  const all = realpathSync(mkdtempSync(join(tmpdir(), "hands-"))), home = join(all, "ovis-collie"), state = join(all, "ovis"), shop = join(all, "shop"), record = join(all, "one.jsonl");
  open.push(all);
  for (const folder of [home, state, shop]) mkdirSync(folder);
  const panes = new Map<string, { id: string; term: string; status: string; agent: { id: string } | null }>(), begun: { name: string; folder: string; text: string }[] = [], said: string[] = [];
  let handed: readonly Handed[] = [], isFree = true, session: string | null = "one";
  const now = { hears: true, writes: true, reads: true, looks: true, knows: true, says: "Two drafts are there.", told: true as true | Promise<boolean>, run: undefined as string | undefined, reading: () => {}, slow: undefined as Promise<void> | undefined };
  const anew = (): Hands => {
    const hands = new Hands({ read: async () => { if (!now.looks) throw new Error("herdr is not there"); const seen = [...panes.values()]; await now.slow; return { panes: seen }; } } as unknown as Runtime, { last: async () => { now.reading(); return { entries: [{ type: "text", text: now.says }] }; } } as unknown as Pick<Chats, "last">, {
      home, beside: all, closed: [state], atWork: () => handed.filter(({ works, gone }) => works && !gone).length, session: () => session, record: async () => now.knows ? record : undefined, isFree: () => isFree, handed: () => handed, keep: (next) => { if (now.writes) handed = next; return now.writes; }, note: (next) => { handed = next; },
      number: () => crypto.randomUUID().replaceAll("-", "").slice(0, 16), say: async (text) => { if (!now.hears) return false; said.push(text); if (now.reads) appendFileSync(record, `${JSON.stringify({ content: text })}\n`); return true; },
    });
    hands.starts = async ({ name, folder, text }) => { begun.push({ name, folder, text }); const id = `w${begun.length}`; panes.set(id, { id, term: `t${id}`, status: "working", agent: { id: "claude" } }); return { pane: id, ...now.looks && { term: `t${id}` }, ...now.run !== undefined && { run: now.run }, told: now.told }; };
    hands.run = () => now.run;
    return hands;
  };
  return { all, home, state, shop, record, panes, begun, said, now, anew, hands: anew(), handed: () => handed, free: (is: boolean) => { isFree = is; }, goes: (to: string | null) => { session = to; } };
}
const work = (more: object = {}) => ({ name: "Homepage", agent: "claude", work: "Make two drafts", ...more });

it("begins an agent in the folder that was named, or in a new one of its own", async () => {
  const { hands, shop, all, begun, handed } = there();
  await hands.take(work({ folder: shop }));
  await hands.take(work({ name: "가게 홈페이지" }));
  await hands.take(work({ name: "가게 홈페이지" }));
  expect(begun.map(({ folder }) => folder)).toEqual([shop, join(all, "ovis-collie-work/가게-홈페이지"), join(all, "ovis-collie-work/가게-홈페이지-2")]);
  expect([existsSync(begun[2]!.folder), begun[0]!.text, handed()[0]]).toEqual([true, "Make two drafts", expect.objectContaining({ pane: "w3", term: "tw3", conversation: "one", works: true })]);
});

it.skipIf(process.platform === "win32")("sends none where Collie's own notes are, nor where something is closed to it, by whatever way", async () => {
  const { hands, all, home, state, begun } = there();
  mkdirSync(join(home, "in"));
  mkdirSync(join(all, "shop/.ssh"));
  symlinkSync(state, join(all, "state"));
  for (const folder of [home, join(home, "in"), all, state, join(all, "state"), join(all, "shop/.ssh"), join(all, "shop/../ovis"), "/", "shop", join(all, "none"), ""]) await expect(hands.take(work({ folder }))).rejects.toThrow(/folder/);
  for (const more of [{ agent: "sh" }, { work: " " }, { name: "" }, { permission: "all" }, { name: "Two\nlines" }]) await expect(hands.take(work(more))).rejects.toThrow("no work to hand on");
  expect(begun).toEqual([]);
});

it("tells once that one is done, when Collie is free, and only in the conversation that handed it on", async () => {
  const { hands, panes, said, free, goes, handed } = there();
  await hands.take(work());
  panes.get("w1")!.status = "idle";
  await hands.look();
  expect(said).toEqual([]);
  free(false);
  panes.get("w1")!.status = "done";
  await hands.look();
  goes("two");
  free(true);
  await hands.look();
  expect(said).toEqual([]);
  goes("one");
  await Promise.all([hands.look(), hands.look()]);
  await hands.look();
  expect(said).toHaveLength(1);
  expect(said[0]).toMatch(/^\[Ovis [0-9a-f]{16}\] "Homepage" is done, in .*not the person's.*\n\nTwo drafts are there\.$/s);
  // it goes on, as somebody spoke to it, and they see it to its end
  panes.get("w1")!.status = "working";
  await hands.look();
  panes.get("w1")!.status = "idle";
  await hands.look();
  await hands.look();
  expect([said.length, handed()[0]!.news]).toEqual([2, undefined]);
});

it("loses no news and tells none twice where Ovis ends in the middle", async () => {
  const { hands, panes, said, now, anew, handed, record } = there();
  await hands.take(work());
  panes.get("w1")!.status = "done";
  now.hears = false;
  await hands.look();
  const { id } = handed()[0]!.news!;
  // it went in, and the one that said it could not write that down any more
  writeFileSync(record, `{"content":"[Ovis ${id}] Homepage is done"}\n`);
  now.hears = true;
  await anew().look();
  expect([said, handed()[0]!.news]).toEqual([[], undefined]);
});

it("takes an agent for its own only in the run of the runtime that it was begun in, though that gives out its pane and its terminal anew", async () => {
  const { hands, panes, said, now, anew, handed } = there();
  now.run = "first";
  await hands.take(work());
  now.told = new Promise(() => {});
  await hands.take(work({ name: "Asks first" }));
  // nobody can say now which run it is, and whoever is there may be another one
  now.run = undefined;
  panes.get("w1")!.status = "done";
  await hands.look();
  expect([said, handed()[1]!.works]).toEqual([[], true]);
  now.run = "second";
  for (const pane of panes.values()) pane.status = "done";
  const next = anew();
  for (let n = 0; n < 4; n += 1) await next.look();
  expect(said.toSorted()).toEqual([expect.stringMatching(/"(Asks first|Homepage)" is gone: the terminals of this PC were started anew/), expect.stringMatching(/"(Asks first|Homepage)" is gone: the terminals of this PC were started anew/)]);
  expect(handed().map(({ gone }) => gone)).toEqual([true, true]);
  // it is started anew while the last words are read, which are another one's then
  now.told = true;
  await next.take(work({ name: "Late" }));
  panes.get("w3")!.status = "done";
  now.reading = () => { now.run = "third"; };
  await next.look();
  expect(said).toHaveLength(2);
  await next.look();
  expect(said.at(-1)).toContain('"Late" is gone: the terminals of this PC were started anew');
  // nobody could say it as that was begun
  now.run = undefined;
  await next.take(work({ name: "Unknown" }));
  panes.get("w4")!.status = "done";
  now.run = "third";
  // one piece of news at a time: the first look finds that the one before was heard
  await next.look();
  await next.look();
  expect(said.at(-1)).toContain('"Unknown" is gone: Ovis cannot tell which terminal is its own');
});

it("tells nothing of work that was opened, or told what to do, while it was looked how all are", async () => {
  const { hands, said, now, handed } = there(), opens = Promise.withResolvers<void>(), told = Promise.withResolvers<boolean>(), { starts } = hands;
  hands.starts = async (work) => { await opens.promise; return starts!(work); };
  now.told = told.promise;
  // the list of terminals comes only once it is open
  for (const [goes, is] of [[() => { opens.resolve(); }, { pane: "w1", untold: true }], [() => { told.resolve(true); }, { pane: "w1", untold: false }]] as const) {
    const taken = is.untold ? hands.take(work()) : undefined, seen = Promise.withResolvers<void>();
    now.slow = seen.promise;
    const looks = hands.look();
    goes();
    await taken;
    await Bun.sleep(0);
    seen.resolve();
    await looks;
    expect([said, handed()[0]]).toEqual([[], expect.objectContaining({ ...is, works: true })]);
    expect(handed()[0]!.gone).toBeUndefined();
  }
});

it("takes another terminal in the same place for none of its own, and four at once for enough", async () => {
  const { hands, panes, said, handed } = there();
  for (let n = 0; n < 4; n += 1) await hands.take(work({ name: `Work ${n}` }));
  await expect(hands.take(work())).rejects.toThrow("4 are at work");
  panes.set("w1", { id: "w1", term: "another", status: "done", agent: { id: "claude" } });
  await hands.look();
  expect([said.length, handed().at(-1)!.gone]).toEqual([1, true]);
  expect(said[0]).toContain('"Work 0" is gone');
  await hands.take(work());
});

it.skipIf(process.platform === "win32")("makes no new folder where a link leads elsewhere", async () => {
  const { hands, all, begun } = there();
  mkdirSync(join(all, ".ssh"));
  symlinkSync(join(all, ".ssh"), join(all, "ovis-collie-work"));
  await expect(hands.take(work())).rejects.toThrow("leads elsewhere");
  expect([begun, readdirSync(join(all, ".ssh"))]).toEqual([[], []]);
});

it("counts those that are only being opened, gives the place of one that was not begun back, and begins none that it cannot write down", async () => {
  const { hands, begun, handed } = there();
  const five = await Promise.allSettled(Array.from({ length: 5 }, () => hands.take(work())));
  expect([five.map(({ status }) => status), begun.length]).toEqual([["fulfilled", "fulfilled", "fulfilled", "fulfilled", "rejected"], 4]);
  const other = there();
  other.hands.starts = async () => { throw new Error("There is no claude on this PC"); };
  for (let n = 0; n < 5; n += 1) await expect(other.hands.take(work())).rejects.toThrow("no claude");
  await other.hands.look();
  expect(other.said).toEqual([]);
  const third = there();
  third.now.writes = false;
  await expect(third.hands.take(work())).rejects.toThrow("nothing was begun");
  expect([third.begun, handed().length]).toEqual([[], 4]);
});

it("says so where Ovis ended while it opened one", async () => {
  const { hands, anew, said, handed } = there();
  hands.starts = () => new Promise(() => {});
  void hands.take(work());
  await hands.look();
  expect(said).toEqual([]);
  await anew().look();
  expect(said.map(newsIn)).toMatchObject([{ name: "Homepage", isDone: false }]);
  expect(said[0]).toContain("may have begun or not");
  expect(handed()[0]).toMatchObject({ gone: true, works: false });
});

it("forgets none that is at work, however many come after it", async () => {
  const { hands, panes, handed } = there();
  await hands.take(work({ name: "Long" }));
  for (let n = 0; n < 40; n += 1) {
    await hands.take(work({ name: `Short ${n}` }));
    panes.delete(handed()[0]!.pane!);
    for (let look = 0; look < 2; look += 1) await hands.look();
  }
  expect([handed().at(-1)!.name, handed().length]).toEqual(["Long", 31]);
});

it("says news again that went in and never came into the record, and not without an end", async () => {
  const { hands, panes, said, now, handed } = there();
  await hands.take(work());
  panes.get("w1")!.status = "done";
  now.reads = false;
  for (let look = 0; look < 30; look += 1) await hands.look();
  expect([said.length, new Set(said).size, handed()[0]!.news]).toEqual([3, 1, undefined]);
});

it("keeps news, said once, for as long as nobody knows where the record is", async () => {
  const { hands, panes, said, now, handed } = there();
  await hands.take(work());
  panes.get("w1")!.status = "done";
  now.knows = false;
  for (let look = 0; look < 30; look += 1) await hands.look();
  expect([said.length, handed()[0]!.news !== undefined]).toEqual([1, true]);
  now.knows = true;
  await hands.look();
  expect([said.length, handed()[0]!.news]).toEqual([1, undefined]);
});

it("says that an agent has ended where only its terminal is left, and gives its place back, but not for a moment without it", async () => {
  const { hands, panes, said, handed } = there();
  await hands.take(work());
  const pane = panes.get("w1")!, looks = async (count: number): Promise<void> => { for (let look = 0; look < count; look += 1) await hands.look(); };
  // it has yet to come
  Object.assign(pane, { agent: null, status: "unknown" });
  await looks(10);
  Object.assign(pane, { agent: { id: "claude" }, status: "working" });
  await looks(1);
  Object.assign(pane, { agent: null, status: "unknown" });
  await looks(2);
  Object.assign(pane, { agent: { id: "claude" }, status: "working" });
  await looks(1);
  expect([said, handed()[0]!.works]).toEqual([[], true]);
  Object.assign(pane, { agent: null, status: "unknown" });
  await looks(5);
  expect(said).toEqual([expect.stringContaining("its agent ended")]);
  expect(handed()[0]).toMatchObject({ gone: true, works: false });
});

it("knows its own news again in a record, and takes nothing that somebody wrote for it", async () => {
  const { hands, panes, said, now } = there();
  now.says = "Two drafts\n\nare there.";
  await hands.take(work());
  await hands.take(work({ name: 'The "gone" is gone: is done, in' }));
  panes.get("w1")!.status = "done";
  for (let look = 0; look < 2; look += 1) await hands.look();
  panes.delete("w2");
  for (let look = 0; look < 2; look += 1) await hands.look();
  expect(said.map(newsIn)).toMatchObject([{ name: "Homepage", text: "Two drafts\n\nare there.", isDone: true }, { name: 'The "gone" is gone: is done, in', text: "", isDone: false }]);
  expect(["[Ovis] is done, in time", '"Homepage" is done, in /shop.', "[Ovis 0a0a0a0a0a0a0a0a] hello", String.raw`[Ovis 0a0a0a0a0a0a0a0a] "\q" is done, in /shop.`].map(newsIn)).toEqual([null, null, null, null]);
});

it("does not say news at once again where Ovis ended right after it, before the record had it, and does so where it never comes there", async () => {
  const { hands, panes, said, now, anew, handed } = there();
  await hands.take(work());
  panes.get("w1")!.status = "done";
  now.reads = false;
  await hands.look();
  const next = anew();
  for (let look = 0; look < 3; look += 1) await next.look();
  expect([said.length, handed()[0]!.news?.said]).toEqual([1, true]);
  for (let look = 0; look < 3; look += 1) await next.look();
  expect([said.length, new Set(said).size]).toEqual([2, 1]);
});

it("follows none that nobody could look at as it began, and says so, as another one may have its pane later", async () => {
  const { hands, panes, begun, said, now, handed } = there();
  now.looks = false;
  expect(await hands.take(work())).toContain("Do not hand it on again");
  now.looks = true;
  panes.get("w1")!.status = "done";
  await hands.look();
  expect([begun.length, said, handed()[0]]).toEqual([1, [], expect.objectContaining({ pane: "w1", gone: true, works: false })]);
});

it("keeps one that asks something before it is told its work, calls it done only after that, and says where it never was told", async () => {
  const { hands, panes, said, now, anew, handed } = there(), tells = Promise.withResolvers<boolean>();
  now.told = tells.promise;
  await hands.take(work());
  // it asks, is answered, and rests: it knows of no work yet
  for (const status of ["blocked", "idle"]) { panes.get("w1")!.status = status; await hands.look(); }
  expect([handed()[0], said]).toEqual([expect.objectContaining({ works: true, untold: true }), []]);
  tells.resolve(true);
  await tells.promise;
  await Bun.sleep(0);
  for (const status of ["working", "done"]) { panes.get("w1")!.status = status; await hands.look(); }
  expect(said.map(newsIn)).toMatchObject([{ name: "Homepage", isDone: true }]);
  now.told = Promise.resolve(false);
  await hands.take(work({ name: "Refused" }));
  await Bun.sleep(0);
  await hands.look();
  now.told = new Promise(() => {});
  await hands.take(work({ name: "Cut off" }));
  // the next Ovis tells it nothing any more, and says one piece of news after the other
  const next = anew();
  for (let look = 0; look < 3; look += 1) await next.look();
  expect(said.slice(1).map(newsIn)).toMatchObject([{ name: "Refused", isDone: false }, { name: "Cut off", isDone: false }]);
});

it("tells of one that was done between two looks, or rests without ever having been seen at work, and not before it had its time", async () => {
  const { hands, panes, said } = there();
  await hands.take(work());
  panes.get("w1")!.status = "idle";
  try {
    setSystemTime(Date.now() + 50_000);
    await hands.look();
    expect(said).toEqual([]);
    setSystemTime(Date.now() + 11_000);
    await hands.look();
  } finally { setSystemTime(); }
  expect(said.map(newsIn)).toMatchObject([{ name: "Homepage", isDone: true, text: "Two drafts are there." }]);
});

it("advertises the handoff tool and input limits accepted by both workers", () => {
  expect(HAND_ON).toBe("mcp__ovis__" + TOOL.name);
  const schema = TOOL.inputSchema.properties;
  const task = { name: "Check", work: "Review the change", agent: "claude" };
  for (const agent of schema.agent.enum) expect(Work.safeParse({ ...task, agent }).success).toBe(true);
  expect(Work.safeParse({ ...task, agent: "unknown" }).success).toBe(false);
  for (const key of ["name", "folder", "work"] as const) {
    const atLimit = "x".repeat(schema[key].maxLength);
    expect(Work.safeParse({ ...task, [key]: atLimit }).success).toBe(true);
    expect(Work.safeParse({ ...task, [key]: atLimit + "x" }).success).toBe(false);
  }
});

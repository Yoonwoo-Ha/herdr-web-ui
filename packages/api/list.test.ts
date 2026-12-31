import { expect, it, setSystemTime, spyOn } from "bun:test";
import { join } from "node:path";
import { Event, type Pane } from "../wire/v1.ts";
import { arrange, stateOf } from "./core.ts";
import { appLayout as layoutOf, ownLayout } from "./core-layout.ts";
import { Chats } from "./chats.ts";
import { createNext, type Host } from "./index.ts";
import { List } from "./list.ts";
import { Pulls } from "./pulls.ts";
import { Rests } from "./rests.ts";
import { type Form, type Found, Homes, type Reading, type Runtime, type State } from "./runtime.ts";

const reading: Reading = {
  version: "1", workspaces: [{ kind: "workspace", id: "w", name: "shop", panes: ["p"], tabs: ["t"] }], tabs: [{ kind: "tab", id: "t", name: null, shape: { pane: "p" }, alone: null }],
  panes: [{ kind: "pane", id: "p", agent: { id: "claude", name: "Claude Code" }, status: "working", given: null, titled: "Fix", terminal: "1", folder: "/shop" }],
  marks: new Map([["p", "1"]]),
};
const appLayout = (document: unknown) => layoutOf(document, (terminal) => !terminal.includes("/"));
/** A runtime that shows what `now` holds, and does not answer while it holds null. */
function fake(now: { reading: Reading | null }): Runtime {
  const none = (): never => { throw new Error("The list only reads"); };
  return { kind: "herdr", read: async () => { if (now.reading === null) throw new Error("gone"); return now.reading; }, state: none, screen: none, history: none, type: none, running: none, open: none, change: none, watched: none, seen: none };
}

it("keeps the list while the runtime does not answer, and says so", async () => {
  const now: { reading: Reading | null } = { reading }, muted = new Set<string>();
  const list = new List(fake(now), "desk", 1_000, undefined, undefined, undefined, null, (pane) => muted.has(pane) ? { quiet: true } : {});
  const events: Event[] = [];
  const end = await list.listen((event) => events.push(event));
  now.reading = null;
  await list.refresh();
  expect(events[1]).toEqual({ type: "change", put: [expect.objectContaining({ kind: "pc", problem: "gone", workspaces: ["w"] })], gone: [] });
  // its alerts are kept here, and are told meanwhile
  muted.add("p");
  await list.refresh();
  muted.clear();
  await list.refresh();
  expect(events.slice(2).map((event) => event.type === "change" && event.put.map((entity) => entity.kind === "pane" && entity.quiet === true))).toEqual([[true], [false]]);
  now.reading = { ...reading, workspaces: [{ ...reading.workspaces[0]!, panes: [] }], panes: [] };
  await list.refresh();
  expect(events[4]).toMatchObject({ put: [{ kind: "pc", problem: null }, { kind: "workspace", panes: [] }], gone: ["pane:p"] });
  end();
});

it("tells of a pane that ended by itself for a minute, whether the runtime's list or the host said first that it is over, and of no other one", async () => {
  try {
    const at = 1_790_000_000_000, two: Reading = { ...reading, panes: [reading.panes[0]!, { ...reading.panes[0]!, id: "q", own: "w2:q", term: "t2", agent: null, given: "Logs" }] }, now: { reading: Reading | null } = { reading: two };
    setSystemTime(at);
    const list = new List(fake(now), "desk", 1_000, undefined, undefined, undefined, null, (pane) => pane === "p" ? { quiet: true, finish: "held" } : {});
    const ended = (): unknown => (list.all() as Event & { type: "all" }).entities.flatMap((entity) => entity.kind === "pc" ? [entity.ended?.map(({ id, at, title, agent, quiet, finish }) => [id, at, title, agent?.id, quiet, finish])] : [])[0];
    await list.refresh();
    list.ended("p");
    now.reading = { ...two, panes: [two.panes[1]!] };
    await list.refresh();
    expect(ended()).toEqual([["p", at, "Fix", "claude", true, "held"]]);
    // the list had it first, and the host calls it as herdr does since it went to another workspace; of one that nobody knew there is nothing to tell
    now.reading = { ...two, panes: [] };
    setSystemTime(at + 30_000);
    await list.refresh();
    setSystemTime(at + 31_000);
    for (const pane of ["w2:q", "q", "none"]) list.ended(pane);
    // the host may say it once more
    setSystemTime(at + 32_000);
    list.ended("w2:q");
    await list.refresh();
    expect(ended()).toEqual([["p", at, "Fix", "claude", true, "held"], ["q", at + 31_000, "Logs", undefined, undefined, undefined]]);
    setSystemTime(at + 62_000);
    await list.refresh();
    expect(ended()).toEqual([["q", at + 31_000, "Logs", undefined, undefined, undefined]]);
    setSystemTime(at + 95_000);
    await list.refresh();
    expect(ended()).toBeUndefined();
  } finally { setSystemTime(); }
});

it("asks how its agents are while it still looks for the chat that is open, and not only after that", async () => {
  const { promise: asked, resolve } = Promise.withResolvers<void>();
  using _rests = spyOn(Rests.prototype, "of").mockImplementation(async (panes) => { resolve(); return [...panes]; });
  // it is found only once they were asked: one after the other this would never end
  using _marks = spyOn(Chats.prototype, "marks").mockImplementation(async () => { await asked; return new Map([["p", "chat"]]); });
  const list = new List(fake({ reading }), "desk");
  await list.refresh();
  expect(list.all()).toMatchObject({ entities: expect.arrayContaining([expect.objectContaining({ kind: "pane", id: "p", chat: "chat" })]) });
});

it("takes a chat that was opened for no change of what its agent does, where its record tells its turns", async () => {
  const seen: (string | undefined)[] = [];
  using _rests = spyOn(Rests.prototype, "of").mockImplementation(async (panes, marks) => { seen.push(marks.get("p")); return [...panes]; });
  using _marks = spyOn(Chats.prototype, "marks").mockResolvedValue(new Map());
  using _selection = spyOn(Chats.prototype, "selection").mockReturnValue("c1");
  for (const id of ["omo", "claude"]) await new List(fake({ reading: { ...reading, panes: [{ ...reading.panes[0]!, agent: { id, name: id } }] } }), "desk").refresh();
  expect(seen).toEqual(["1", "1 c1"]);
});

it("asks for no pull requests where somebody turned them off", async () => {
  using asked = spyOn(Pulls.prototype, "place").mockImplementation((workspaces) => [...workspaces]);
  let wanted = false;
  const list = new List(fake({ reading }), "desk", 1_000, undefined, undefined, undefined, null, undefined, undefined, () => wanted);
  await list.refresh();
  expect(asked).not.toHaveBeenCalled();
  wanted = true;
  await list.refresh();
  expect(asked).toHaveBeenCalledTimes(1);
});

it("calls a worktree as the conversation in it while that is wanted, and as before once it is not", async () => {
  const name = "worktree-clear-valley-41ab", now = { reading: { ...reading, workspaces: [{ ...reading.workspaces[0]!, name, folder: `/trees/${name}`, repo: { id: "r", linked: true } }] } };
  let wanted = true;
  // a runtime of another machine: what it says of a repository is not looked up on this disk
  const list = new List({ ...fake(now), elsewhere: "vps" }, "desk", 1_000, undefined, undefined, undefined, null, undefined, undefined, undefined, undefined, () => wanted);
  const names = async () => { await list.refresh(); return (list.all() as Event & { type: "all" }).entities.flatMap((entity) => entity.kind === "workspace" ? [entity.name] : []); };
  expect(await names()).toEqual(["Fix"]);
  wanted = false;
  expect(await names()).toEqual([name]);
});

it("tells all that is there once a runtime answers that did not when Ovis was started, and never waits for it with what the host says", async () => {
  const now: { reading: Reading | null } = { reading: null };
  let usage = true;
  const settings = { claudeLaunchMode: "plan" }, list = new List(fake(now), "desk", 1_000, undefined, undefined, undefined, null, undefined, () => ({ usage, settings }));
  const events: Event[] = [];
  const end = await list.listen((event) => events.push(event));
  usage = false;
  expect(list.all()).toMatchObject({ entities: [{ kind: "pc", version: null, usage: false }] });
  now.reading = reading;
  await list.refresh();
  expect(events).toMatchObject([{ type: "all", entities: [{ version: null, usage: true, settings }] }, { type: "all", entities: [{ version: "1" }, { kind: "workspace" }, { kind: "tab" }, { kind: "pane" }] }]);
  end();
});

it("says of a first reading that takes its time that it is read, and that there is no answer only once one failed", async () => {
  let answer = Promise.withResolvers<Reading>();
  const list = new List({ ...fake({ reading }), read: () => answer.promise }, "desk"), pc = () => list.late().type === "all" && (list.late() as Event & { type: "all" }).entities[0];
  const first = list.refresh();
  expect(Event.parse(list.late())).toMatchObject({ entities: [{ kind: "pc", version: null, problem: "no answer yet", reads: true }] });
  answer.reject(new Error("no answer in 10000 ms"));
  await first;
  expect(pc()).toMatchObject({ problem: "no answer in 10000 ms" });
  expect(pc()).not.toHaveProperty("reads");
  // it is there again, and what was known stays while somebody new waits
  answer = Promise.withResolvers();
  answer.resolve(reading);
  await list.refresh();
  expect(list.late()).toMatchObject({ entities: [{ problem: "no answer yet", reads: true, workspaces: ["w"] }, { kind: "workspace" }, { kind: "tab" }, { kind: "pane" }] });
  expect(list.all().entities[0]).not.toHaveProperty("reads");
});

it("tells who started a pane, by the runtime's word before the host's", async () => {
  const pane = reading.panes[0]!, panes = [pane, { ...pane, id: "opened" }, { ...pane, id: "both", parent: "opened" }];
  const list = new List(fake({ reading: { ...reading, panes } }), "desk", 1_000, undefined, undefined, undefined, null, (id) => ({ parent: id === "p" ? undefined : "p" }));
  await list.refresh();
  expect(["p", "opened", "both"].map((id) => list.pane(id)?.parent)).toEqual([undefined, "p", "opened"]);
  // the tab of the first is closed, of which the host hears nothing
  panes.shift();
  await list.refresh();
  expect(["opened", "both"].map((id) => list.pane(id)?.parent)).toEqual([undefined, "opened"]);
});

it("tells a late word that an agent's work was seen from one about its last work", async () => {
  const now = (since: number): Reading => ({ ...reading, panes: [{ ...reading.panes[0]!, status: "done", since }], marks: new Map([["p", `${since}`]]) });
  const held = { reading: now(5) }, runtime: Runtime = { ...fake(held), seen: async () => true, state: async () => null, screen: async () => "", history: async () => "", running: async () => ({ folder: "/", session: null, processes: [] }) };
  const list = new List(runtime, "desk");
  await list.refresh();
  expect(await list.seen("p", 5)).toBe(true);
  // the reading that this word began is shared by whoever asks meanwhile
  await list.refresh();
  held.reading = now(9);
  await list.refresh();
  expect([await list.seen("p", 5), await list.seen("p", 9)]).toEqual([false, true]);
});

it("shows an agent that handed a page over as one that waits, whatever its turn does, until it has that back", async () => {
  const works = { ...reading, panes: [{ ...reading.panes[0]!, since: 3 }] }, now: { reading: Reading | null } = { reading: works }, handed = { at: 7, reason: "Check it, then press Apply" };
  let waits = true;
  const runtime: Runtime = { ...fake(now), state: async () => null, screen: async () => "", history: async () => "", running: async () => ({ folder: "/", session: null, processes: [] }) };
  const list = new List(runtime, "desk", 1_000, undefined, undefined, undefined, null, () => waits ? { handed } : {}), events: Event[] = [];
  const end = await list.listen((event) => events.push(event)), shown = () => (list.all() as Event & { type: "all" }).entities.find(({ kind }) => kind === "pane") as Pane;
  const is = (more: Partial<Found>): Promise<void> => { now.reading = { ...works, panes: [{ ...works.panes[0]!, ...more }], marks: new Map([["p", JSON.stringify(more)]]) }; return list.refresh(); };
  expect(shown()).toMatchObject({ status: "blocked", since: 7, handed });
  // whoever writes to it is told how it is
  expect(list.pane("p")?.status).toBe("working");
  // its turn ends, and nobody hears that it has finished
  await is({ status: "done", since: 9, failed: true });
  expect([events.length, list.pane("p")?.status, shown().status, shown().failed]).toEqual([1, "done", "blocked", undefined]);
  // what it asks on its screen as well it asks since then
  await is({ status: "blocked", since: 12 });
  expect(shown()).toMatchObject({ status: "blocked", since: 12, handed });
  await is({ status: "done", since: 9 });
  // it has the page back while the runtime does not answer
  [now.reading, waits] = [null, false];
  await list.refresh();
  expect([shown().status, shown().since, shown().handed]).toEqual(["done", 9, undefined]);
  end();
});

it("shows the question of an agent that has just started, while the runtime does not know yet that it waits", async () => {
  const screen = await Bun.file(join(import.meta.dir, "../agents/claude/recordings/2.1.356-trust.txt")).text();
  const panes = [{ ...reading.panes[0]!, status: "unknown" as const }];
  const runtime: Runtime = { ...fake({ reading: { ...reading, panes } }), state: async () => ({ agent: "claude", status: "unknown", mark: "1", since: null }), screen: async () => screen };
  const list = new List(runtime, "desk");
  await list.refresh();
  expect(list.all()).toMatchObject({ entities: [{ kind: "pc" }, { kind: "workspace" }, { kind: "tab" }, { kind: "pane" }, { kind: "question", pane: "p", options: [{ label: expect.stringMatching(/^No/) }, { label: expect.stringMatching(/^Yes/) }] }] });
});

it("tells an agent as working whose own line counts its seconds, while herdr does not know what it does", async () => {
  const told = async (agent: string, recording: string): Promise<string | undefined> => {
    const screen = await Bun.file(join(import.meta.dir, `../agents/${agent}/recordings/${recording}.ansi`)).text(), panes = [{ ...reading.panes[0]!, agent: { id: agent, name: agent }, status: "unknown" as const }];
    const list = new List({ ...fake({ reading: { ...reading, panes } }), state: async () => ({ agent, status: "unknown", mark: "1", since: null }), screen: async () => screen }, "desk");
    await list.refresh();
    return list.pane("p")?.status;
  };
  expect([await told("claude", "2.1.357-queued-runs"), await told("codex", "0.179.0-input-working-draft"), await told("claude", "2.1.354-input-draft")]).toEqual(["working", "working", "unknown"]);
});

it("goes on telling it so where its screen cannot be read for once", async () => {
  const screen = await Bun.file(join(import.meta.dir, "../agents/claude/recordings/2.1.357-queued-runs.ansi")).text(), panes = [{ ...reading.panes[0]!, agent: { id: "claude", name: "Claude" }, status: "unknown" as const }];
  let fails = false;
  const list = new List({ ...fake({ reading: { ...reading, panes } }), state: async () => ({ agent: "claude", status: "unknown", mark: "1", since: null }), screen: async () => { if (fails) throw new Error("no answer"); return screen; } }, "desk");
  await list.refresh();
  fails = true;
  await list.refresh();
  expect(list.pane("p")?.status).toBe("working");
});

it("tells an agent as working that the runtime calls blocked for a question it goes on without", async () => {
  const screen = await Bun.file(join(import.meta.dir, "../agents/codex/recordings/0.179.0-aside.ansi")).text();
  const panes = [{ ...reading.panes[0]!, agent: { id: "codex", name: "Codex" }, status: "blocked" as const }];
  const list = new List({ ...fake({ reading: { ...reading, panes } }), state: async () => ({ agent: "codex", status: "blocked", mark: "1", since: null }), running: async () => ({ folder: "/", session: null, processes: [] }), history: async () => "", screen: async () => screen }, "desk");
  await list.refresh();
  expect(list.all()).toMatchObject({ entities: [{ kind: "pc" }, { kind: "workspace" }, { kind: "tab" }, { kind: "pane", status: "working", asks: 1 }] });
});

it("asks nobody anything for an agent that the runtime calls blocked and whose line for messages is there, but not for long where nothing says why", async () => {
  const screen = await Bun.file(join(import.meta.dir, "../agents/claude/recordings/2.1.354-input-draft.ansi")).text();
  const told = async (now: Partial<State>, later = 0): Promise<unknown> => {
    const runtime: Runtime = { ...fake({ reading: { ...reading, panes: [{ ...reading.panes[0]!, status: "blocked", since: 5 }] } }), running: async () => ({ folder: "/", session: null, processes: [] }), history: async () => "", state: async () => ({ agent: "claude", status: "blocked", mark: "1", since: 5, ...now }), screen: async () => screen };
    const list = new List(runtime, "desk", 1_000, undefined, undefined, { of: async (panes: Pane[]) => panes } as unknown as Rests);
    await list.refresh();
    if (later) try { setSystemTime(Date.now() + later); await list.refresh(); } finally { setSystemTime(); }
    const [, , , pane, ...more] = (list.all() as Extract<Event, { type: "all" }>).entities;
    return [(pane as Pane).status, more.length];
  };
  expect(await told({})).toEqual(["working", 0]);
  expect(await told({}, 4_000)).toEqual(["blocked", 1]);
  expect(await told({ otherwise: "done" }, 4_000)).toEqual(["done", 0]);
  // it is read a moment later: what it is by then the next reading tells
  expect(await told({ status: "done" })).toEqual(["blocked", 0]);
});

it("tells an agent that somebody stopped while it asked as one that waits for nobody, until it goes on", async () => {
  const screen = await Bun.file(join(import.meta.dir, "../agents/pi/recordings/1.4.0-permission.txt")).text(), panes = [{ ...reading.panes[0]!, agent: { id: "pi", name: "Pi" }, status: "blocked" as const }];
  let front = { pid: 7, argv: ["pi"] };
  const list = new List({ ...fake({ reading: { ...reading, panes } }), state: async () => ({ agent: "pi", status: "blocked", mark: "1", since: 5 }), running: async () => ({ folder: "/", session: null, processes: [front] }), history: async () => "", screen: async () => screen }, "desk");
  const told = async (pid: number, ...argv: string[]): Promise<unknown> => {
    front = { pid, argv };
    await list.refresh();
    return [list.pane("p")?.status, (list.all() as Extract<Event, { type: "all" }>).entities.filter(({ kind }) => kind === "question").length];
  };
  expect([await told(7, "pi"), await told(5, "-zsh"), await told(9, "vim", "a.md"), await told(5, "-zsh"), await told(7, "pi")]).toEqual([["blocked", 1], ["unknown", 0], ["unknown", 0], ["unknown", 0], ["blocked", 1]]);
});

it("shows a dialog that a message opened, however long the agent worked before, also when nobody listened meanwhile", async () => {
  let screen = "", looks = 0;
  const now = { reading };
  const runtime: Runtime = { ...fake(now), state: async () => ({ agent: "claude", status: "working", mark: "1", since: null }), screen: async () => { looks++; return screen; } };
  const list = new List(runtime, "desk");
  await list.refresh();
  expect(looks).toBe(0);
  list.expect("p");
  await list.refresh();
  screen = await Bun.file(join(import.meta.dir, "../agents/claude/recordings/2.1.356-trust.txt")).text();
  now.reading = { ...reading, panes: [{ ...reading.panes[0]!, status: "idle" }] };
  try {
    setSystemTime(Date.now() + 60_000);
    await list.refresh();
  } finally { setSystemTime(); }
  expect(list.all()).toMatchObject({ entities: [{}, {}, {}, {}, { kind: "question", pane: "p" }] });
});

it("shows a dialog in which an agent waits that the runtime calls at rest, also one from before anybody listened", async () => {
  const dialog = await Bun.file(join(import.meta.dir, "../agents/agy/recordings/1.5.19-edit-file.txt")).text();
  let status: "idle" | "done" | "working" = "idle", screen: string | null = "Done", looks = 0, up = true;
  const panes = (): Reading["panes"] => [{ ...reading.panes[0]!, agent: { id: "agy", name: "Antigravity" }, status }];
  const runtime: Runtime = {
    ...fake({ reading }), read: async () => { if (!up) throw new Error("gone"); return { ...reading, panes: panes() }; }, state: async () => ({ agent: "agy", status, mark: status, since: null }),
    screen: async () => { looks++; if (screen === null) throw new Error("busy"); return screen; },
  };
  const asks = async (list: List): Promise<boolean> => { await list.refresh(); return JSON.stringify(list.all()).includes('"kind":"question"'); };
  // one that rests without a dialog costs one look and no more
  const calm = new List(runtime, "desk");
  (await calm.listen(() => {}))();
  for (let times = 0; times < 4; times++) await calm.refresh();
  expect(looks).toBe(1);

  const list = new List(runtime, "desk");
  // read for an answer into another pane, while nobody listens
  await list.refresh();
  await list.refresh();
  screen = null;
  const end = await list.listen(() => {});
  expect(await asks(list)).toBe(false);
  screen = dialog;
  expect(await asks(list)).toBe(true);
  [status, screen] = ["working", "Reading"];
  expect(await asks(list)).toBe(false);
  // it comes to rest a moment before its dialog is drawn
  status = "idle";
  expect(await asks(list)).toBe(false);
  screen = dialog;
  expect(await asks(list)).toBe(true);
  // whoever looks at the list alone, or counts who waits, has to see it too
  expect(list.pane("p")).toMatchObject({ status: "blocked", since: expect.any(Number) });
  // answered: the runtime tells only a moment later that it works, and until then it has not finished
  [status, screen] = ["done", "Reading"];
  expect(await asks(list)).toBe(false);
  expect(list.pane("p")?.status).toBe("working");
  expect(await asks(list)).toBe(false);
  expect(list.pane("p")?.status).toBe("done");
  end();

  [status, screen, up] = ["idle", dialog, false];
  const early = new List(runtime, "desk"), over = await early.listen(() => {});
  up = true;
  expect(await asks(early)).toBe(true);
  over();
});

it("shows what an extension of an agent asks in a form of its own, whatever the runtime calls that agent from then on, until it has its answer", async () => {
  const none = (): never => { throw new Error("The list only reads"); };
  for (const called of ["working", "blocked", "idle", "done", "unknown"] as const) {
    let form: Form | null = null, status: Pane["status"] = "working";
    const list = new List({
      ...fake({ reading }), read: async () => ({ ...reading, panes: [{ ...reading.panes[0]!, agent: { id: "pi", name: "Pi" }, status }] }), form: async () => form,
      state: async () => ({ agent: "pi", status, mark: status, since: null }), screen: async () => "", running: async () => ({ folder: "/", session: null, processes: [] }), history: async () => "",
    }, "desk", 1_000, undefined, undefined, { of: async (panes: Pane[]) => panes } as unknown as Rests);
    const told = async (): Promise<unknown> => { await list.refresh(); return [list.pane("p")?.status, ...(list.all() as Extract<Event, { type: "all" }>).entities.flatMap((entity) => entity.kind === "question" ? [entity.text, entity.asked] : [])]; };
    expect(await told()).toEqual(["working"]);
    [form, status] = [{ asked: { text: "Which part first?", about: null, many: false, write: true, options: [] }, mark: "1", since: 5, answer: none }, called];
    expect([called, await told(), await told()]).toEqual([called, ["blocked", "Which part first?", 5], ["blocked", "Which part first?", 5]]);
    [form, status] = [null, "working"];
    expect(await told()).toEqual(["working"]);
  }
});

it("ends the stream with the right to read it", async () => {
  let endRight = (): void => {};
  let released = false;
  const answer = await createNext(fake({ reading })).fetch(new Request("http://pc/v1/events"), (end) => { endRight = end; return () => { released = true; }; });
  const reader = answer!.body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  expect(Event.parse(JSON.parse(first.replace("data: ", "")))).toMatchObject({ type: "all" });
  endRight();
  expect(await reader.read()).toEqual({ done: true, value: undefined });
  expect(released).toBe(true);
});

it("tells everybody that a person has a page whose pane is gone, and what it is only to who asks for that", async () => {
  const page = { id: "bp_1", pane: "w9:p9", url: "https://example.com/account", title: "My account" }, left = [page];
  const pages = { of: () => null, left: () => left, listen: () => {}, size: async () => {}, does: async () => undefined };
  const host = { usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => undefined, access: () => "all", finish: () => undefined, muted: () => false, mute() {}, typed() {}, seen() {}, server: () => undefined, others: () => [], ask: async () => new Response(), pages } as unknown as Host;
  const next = createNext(fake({ reading }), null, host), told = async (types: boolean): Promise<string> => {
    const reader = (await next.fetch(new Request("http://pc/v1/events"), undefined, null, types))!.body!.getReader(), first = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    return first;
  };
  for (const types of [true, false]) {
    const first = await told(types);
    expect(first).toContain('"browses":true,"pages":[{"id":"bp_1","pane":"w9:p9"}]');
    expect(first).not.toMatch(/example\.com|My account/);
  }
  const ask = async (method: string) => { const answer = (await next.fetch(new Request("http://pc/v1/pages", { method })))!; return [answer.status, answer.ok && await answer.json()]; };
  expect([await ask("POST"), await ask("GET")]).toEqual([[200, { pages: [{ id: "bp_1", url: page.url, title: page.title }] }], [405, false]]);
  left.length = 0;
  expect(await told(true)).not.toContain('"pages"');
});

it("tells a device that may only look that it is one", async () => {
  const told = async (types: boolean): Promise<unknown> => {
    const reader = (await createNext(fake({ reading })).fetch(new Request("http://pc/v1/events"), undefined, null, types))!.body!.getReader();
    const { watch } = Event.parse(JSON.parse(new TextDecoder().decode((await reader.read()).value).replace("data: ", ""))) as { watch?: true };
    await reader.cancel();
    return watch;
  };
  expect([await told(false), await told(true)]).toEqual([true, undefined]);
});

it("listens to nothing once the right to read ended, even before the first event", async () => {
  let released = false;
  const list = new List(fake({ reading }), "desk");
  const stopped = Promise.withResolvers<void>();
  const listen = list.listen.bind(list);
  list.listen = async (listener) => { const stop = await listen(listener); return () => { stop(); stopped.resolve(); }; };
  const answer = await createNext(fake({ reading }), null, null, undefined, undefined, list).fetch(new Request("http://pc/v1/events"), (end) => { end(); return () => { released = true; }; });
  await stopped.promise;
  expect(await answer!.body!.getReader().read()).toEqual({ done: true, value: undefined });
  expect(released).toBe(true);
});

it("keeps nothing for a reader that fell behind, and tells it everything afresh", async () => {
  const now: { reading: Reading | null } = { reading };
  const list = new List(fake(now), "desk");
  const reader = (await createNext(fake(now), null, null, undefined, undefined, list).fetch(new Request("http://pc/v1/events")))!.body!.getReader();
  const next = async (): Promise<unknown> => Event.parse(JSON.parse(new TextDecoder().decode((await reader.read()).value).replace("data: ", "")));
  const title = (words: string): Promise<void> => { now.reading = { ...reading, panes: [{ ...reading.panes[0]!, titled: words }] }; return list.refresh(); };
  expect(await next()).toMatchObject({ type: "all" });
  for (const words of ["One", "Two", "Three"]) await title(words);
  expect(await next()).toMatchObject({ type: "all", entities: [{ kind: "pc" }, { kind: "workspace" }, { kind: "tab" }, { title: "Three" }] });
  await title("Four");
  expect(await next()).toMatchObject({ type: "change", put: [{ title: "Four" }] });
  await reader.cancel();
});

it("orders herdr-core's terminals by the layout, a started one beside the one that started it, another machine's not at all", () => {
  const terminal = (address: string, more: object = {}) => ({ address, state: "live", cwd: `/${address}`, labels: {}, records: {}, ...more });
  const own = ownLayout({ schema: 1, workspaces: [{ id: "b", tabs: [{ id: "b1", root: { split: "down", ratio: 0.3, first: { leaf: "t3" }, second: { split: "right", ratio: 0.5, first: { leaf: "gone" }, second: { leaf: "t2" } } } }] }, { id: "a", tabs: [] }] });
  const terminals = [
    terminal("t1", { labels: { "herdr.space": "a", "ovis.workspace": "Shop" } }), terminal("t2", { labels: { "herdr.space": "b", "herdr.tab": "b1", "ovis.tab": "Logs" } }), terminal("t3", { labels: { "herdr.space": "b", "herdr.tab": "b1" } }),
    terminal("t4", { parent: "t1" }), terminal("t5"), terminal("vps/t6"), terminal("t7", { state: "finished" }),
  ];
  const names = ({ workspaces }: Omit<Reading, "version">) => workspaces.map(({ id, name, panes }) => `${id} ${name}: ${panes.join(" ")}`);
  const ours = arrange(terminals, null, own);
  expect(names(ours)).toEqual(["b t3: t3 t2", "a Shop: t1 t4", "hc-other Other terminals: t5"]);
  expect(ours.panes.filter(({ parent }) => parent).map(({ id, parent }) => [id, parent])).toEqual([["t4", "t1"]]);
  // one that somebody moved out stays there, and takes along what it started
  expect(names(arrange([...terminals.slice(0, 3), terminal("t4", { parent: "t1", labels: { "ovis.other": "1" } }), terminal("t5", { parent: "t4" })], null, own))).toEqual(["b t3: t3 t2", "a Shop: t1", "hc-other Other terminals: t4 t5"]);
  // one that is not here any more, or not of this PC, started nobody
  expect(arrange([terminal("t1", { parent: "gone" }), terminal("t2", { parent: "vps/t6" }), terminal("t3", { parent: "t3" }), terminal("vps/t6")], null, own).panes.filter(({ parent }) => parent)).toEqual([]);
  // a tab without those that are gone, and one of its own for each terminal that is in none
  expect(ours.tabs[0]).toEqual({ kind: "tab", id: "b:b1", name: "Logs", alone: null, shape: { split: "down", share: 0.3, first: { pane: "t3" }, second: { pane: "t2" } } });
  expect(ours.workspaces.map(({ tabs }) => tabs)).toEqual([["b:b1"], ["a::t1", "a::t4"], ["hc-other::t5"]]);
  // where the Herdr app arranges the core, its document says what is where
  const app = appLayout({ spaces: [{ id: "x", name: "Mine", tabs: [{ id: "x1", name: "Notes", root: { content: { terminal: "t5" } } }] }] });
  expect(names(arrange(terminals, app, own))).toEqual(["x Mine: t5", "a Shop: t1 t4", "b t2: t2 t3"]);
  // right after it also where another tab came first, and a name somebody gave stays, the agent's own too
  const started = arrange([
    terminal("t1", { labels: { "herdr.space": "a" } }), terminal("t2", { labels: { "herdr.space": "a", "herdr.tab": "a2", "ovis.tab": "Claude Code" }, status: { app: "claude", state: "idle" } }),
    terminal("t3", { parent: "t1" }), terminal("t4", { parent: "t3" }),
  ], null, []);
  expect(started.tabs.map(({ id, name }) => [id, name])).toEqual([["a::t1", null], ["a::t3", null], ["a::t4", null], ["a:a2", "Claude Code"]]);
  // a height in pixels is one of about a window's, and the rest is shared by weight
  const beside = appLayout({ spaces: [{ id: "x", tabs: [{ id: "x1", root: { type: "column", children: [{ size: { px: 300 }, content: { terminal: "t1" } }, { size: { weight: 1 }, content: { terminal: "t2" } }] } }] }] });
  expect(beside![0]!.tabs[0]!.shape).toEqual({ split: "down", share: 0.3, first: { pane: "t1" }, second: { pane: "t2" } });
  // those without any are as large as each other
  const none = appLayout({ spaces: [{ id: "x", tabs: [{ id: "x1", root: { type: "row", children: ["t1", "t2", "t3"].map((terminal) => ({ size: { weight: 0 }, content: { terminal } })) } }] }] });
  expect(none![0]!.tabs[0]!.shape).toMatchObject({ share: 1 / 3, second: { share: 0.5 } });
  // and one that is not here has no part in it
  const local = appLayout({ spaces: [{ id: "x", tabs: [{ id: "x1", root: { type: "row", children: [["t1", 1], ["t2", 1], ["vps/t3", 8]].map(([terminal, weight]) => ({ size: { weight }, content: { terminal } })) } }] }] });
  expect(local![0]!.tabs[0]!.shape).toEqual({ split: "right", share: 0.5, first: { pane: "t1" }, second: { pane: "t2" } });
  // inside a part it is one of that part
  const inside = appLayout({ spaces: [{ id: "x", tabs: [{ id: "x1", root: { type: "row", children: [{ size: { px: 500 }, type: "row", children: [{ size: { px: 300 }, content: { terminal: "t1" } }, { content: { terminal: "t2" } }] }, { content: { terminal: "t3" } }] } }] }] });
  expect(inside![0]!.tabs[0]!.shape).toEqual({ split: "right", share: 0.5, first: { split: "right", share: 0.6, first: { pane: "t1" }, second: { pane: "t2" } }, second: { pane: "t3" } });
  // two workspaces may each have a tab of that name
  const twice = arrange(["t1", "t2", "t3"].map((address) => terminal(address, { labels: { "herdr.space": address === "t1" ? "b" : "c", "herdr.tab": "b1" } })), null, own);
  expect(twice.workspaces.map(({ tabs, panes }) => [tabs, panes])).toEqual([[["b:b1"], ["t1"]], [["c:b1"], ["t2", "t3"]]]);
  // a newer Ovis's document says nothing to this one
  expect(ownLayout({ schema: 2, workspaces: [{ id: "b", tabs: [] }] })).toBeNull();
});

it("calls a herdr-core tab by the name somebody gave it, not by the agent's, which the Herdr app gives every tab", () => {
  const app = (name: string) => appLayout({ spaces: [{ id: "x", tabs: [{ id: "x1", name, root: { content: { terminal: "t1" } } }] }] });
  const name = (byApp: string | null, agent: string, labels: Record<string, string>) => {
    const { tabs, workspaces } = arrange([{ address: "t1", state: "live", cwd: "/shop", labels: { "herdr.space": "x", "herdr.tab": "x1", ...labels }, records: {}, status: { app: agent, state: "idle" } }], byApp === null ? null : app(byApp), []);
    return [workspaces[0]!.name, tabs[0]!.name];
  };
  expect(name("Claude Code", "claude-code", { where: "Work / Claude Code" })).toEqual(["Work", null]);
  expect(name("Oh-My-Pi", "omp", {})).toEqual(["shop", null]);
  expect(name("Codex", "claude-code", {})).toEqual(["shop", "Codex"]);
  // of two agents it takes the one that stands first
  const two = appLayout({ spaces: [{ id: "x", tabs: [{ id: "x1", name: "Codex", root: { type: "row", children: ["t2", "t1"].map((terminal) => ({ content: { terminal } })) } }] }] });
  expect(arrange(["claude-code", "codex"].map((agent, i) => ({ address: `t${i + 1}`, state: "live", cwd: "/shop", labels: {}, records: {}, status: { app: agent, state: "idle" } })), two, []).tabs[0]!.name).toBeNull();
  // the app writes it on the terminals too, and a tab without one by its number
  expect(name("", "claude-code", { where: "Work / Logs", "ovis.workspace": "Web", "ovis.tab": "Tail" })).toEqual(["Work", "Logs"]);
  expect(name("", "claude-code", { where: "Work / 3", "ovis.tab": "Tail" })).toEqual(["Work", "Tail"]);
  // where the app is gone its words are the older ones
  expect(name(null, "claude-code", { where: "Work / Logs", "ovis.workspace": "Web", "ovis.tab": "Tail" })).toEqual(["Web", "Tail"]);
});

it("tells which checkout a herdr-core workspace is on, from its terminals' labels, else the folder it was opened in", () => {
  const checkout = { repo_key: "/shop/.git", checkout_path: "/trees/retry", is_linked_worktree: true };
  const terminal = (address: string, labels: Record<string, string>) => ({ address, state: "live", cwd: `/${address}`, labels, records: {}, foreground: { cwd: "/elsewhere" } });
  const { workspaces } = arrange([terminal("t1", { "herdr.space": "a" }), terminal("t2", { "herdr.space": "a", "ovis.worktree": JSON.stringify(checkout) }), terminal("t3", { "herdr.space": "b", "ovis.worktree": "{" }), terminal("t4", {})], null, []);
  expect(workspaces.map(({ id, folder, repo }) => [id, folder, repo])).toEqual([["a", "/trees/retry", { id: "/shop/.git", linked: true }], ["b", "/t3", undefined], ["hc-other", undefined, undefined]]);
});

it("leaves a herdr-core workspace in its folder when a tab is put before the others, until no terminal of that folder is left", () => {
  const places = new Homes(), folder = (...order: string[]) => arrange(["t1", "t2"].map((address) => ({ address, state: "live", cwd: `/${address}`, labels: { "herdr.space": "a", "herdr.tab": address }, records: {} })).filter(({ address }) => order.includes(address)),
    null, ownLayout({ schema: 1, workspaces: [{ id: "a", tabs: order.map((id) => ({ id, root: { leaf: id } })) }] }), undefined, places).workspaces[0]!.folder;
  expect([folder("t1", "t2"), folder("t2", "t1"), folder("t2")]).toEqual(["/t1", "/t1", "/t2"]);
});

it("shows a herdr-core turn as finished until somebody looked, on whichever client", () => {
  const status = (turn: number, labels: Record<string, string>, state = "idle") =>
    arrange([{ address: "t1", state: "live", cwd: "/", turn, labels, status: { app: "claude", state }, records: {} }], null, [], new Map([["t1", 1]])).panes[0]!.status;
  expect([status(1, {}), status(2, {}), status(2, { "herdr.seen": "2" }), status(3, { "herdr.seen": "2" }), status(2, { "herdr.seen": "2x" })]).toEqual(["idle", "done", "idle", "done", "done"]);
  // an error ended it, or was there before it did anything
  expect([status(2, {}, "error"), status(2, { "herdr.seen": "2" }, "error"), status(1, {}, "error")]).toEqual(["done", "idle", "idle"]);
});

it("knows a herdr-core agent called blocked that still takes a message: one that is to be signed in, and Antigravity whose turn ended on a plan", () => {
  const otherwise = (app: string, kind: string, msg: string, seen: Record<string, string> = {}) => stateOf({ address: "t1", state: "live", cwd: "/", turn: 2, labels: seen, status: { app, state: "blocked", kind, msg }, records: {} }, new Map([["t1", 1]]))?.otherwise;
  expect([otherwise("claude-code", "auth", "Not logged in"), otherwise("claude-code", "auth", "Not logged in", { "herdr.seen": "2" }), otherwise("antigravity", "permission", "Approve plan")]).toEqual(["done", "idle", "done"]);
  expect([otherwise("claude-code", "permission", "Bash"), otherwise("antigravity", "permission", "Run: make"), otherwise("antigravity", "question", "Approve plan")]).toEqual([undefined, undefined, undefined]);
});

it("takes an agent that says its commands still run as one at work in the background, and the same words of another as nothing", () => {
  const read = (app: string, msg?: string): unknown => {
    const [{ status, background, since }] = arrange([{ address: "t1", state: "live", cwd: "/", labels: {}, status: { app, state: "working", msg }, status_ms: 5, records: {} }], null, []).panes as [Found];
    return { status, background, since };
  };
  expect(read("claude-code", "2 shells still running")).toEqual({ status: "working", background: true });
  for (const said of [read("claude-code"), read("claude-code", "Fixing the login"), read("codex", "2 shells still running")]) expect(said).toEqual({ status: "working", since: 5 });
});

it("tells how far an agent is with its plan, also while the runtime does not answer, and that it has none any more", async () => {
  const now: { reading: Reading | null } = { reading };
  let plan: Pane["plan"] = { done: 1, total: 3, current: "Write the test" };
  const list = new List(fake(now), "desk", 1_000, undefined, undefined, undefined, null, () => ({ plan })), told: unknown[] = [];
  const end = await list.listen((event) => { if (event.type === "change") told.push(...event.put.flatMap((entity) => entity.kind === "pane" ? [entity.plan] : [])); });
  expect(list.pane("p")?.plan).toEqual({ done: 1, total: 3, current: "Write the test" });
  now.reading = null;
  plan = { done: 2, total: 3 };
  await list.refresh();
  now.reading = reading;
  plan = undefined;
  await list.refresh();
  expect(told).toEqual([{ done: 2, total: 3 }, undefined]);
  end();
});

it("tells how much of a context is left in steps of one percent, also while the runtime does not answer, and that nobody knows it any more", async () => {
  const now: { reading: Reading | null } = { reading };
  let context: Pane["context"] = { used: 76_100, window: 200_000 };
  const list = new List(fake(now), "desk", 1_000, undefined, undefined, undefined, null, () => ({ context })), told: unknown[] = [];
  const end = await list.listen((event) => { if (event.type === "change") told.push(...event.put.flatMap((entity) => entity.kind === "pane" ? [entity.context] : [])); });
  expect(list.pane("p")?.context).toEqual({ used: 76_000, window: 200_000 });
  // of a few words more nobody hears, nor of the same again
  for (const used of [76_400, 76_900, 76_900, 77_100]) { context = { used, window: 200_000 }; await list.refresh(); }
  expect(told).toEqual([{ used: 78_000, window: 200_000 }]);
  now.reading = null;
  context = { used: 90_000, window: 200_000 };
  await list.refresh();
  now.reading = reading;
  context = undefined;
  await list.refresh();
  expect(told.slice(1)).toEqual([{ used: 90_000, window: 200_000 }, undefined]);
  expect(Object.keys(JSON.parse(JSON.stringify(list.pane("p"))) as object)).not.toContain("context");
  end();
});

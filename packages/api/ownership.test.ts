import { expect, it, setSystemTime } from "bun:test";
import { join } from "node:path";
import type { Agent, Claim, Records } from "../agents/agent.ts";
import { AGENTS } from "../agents/index.ts";
import type { Status } from "../wire/v1.ts";
import { Chats, nameOf } from "./chats.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Input, Runtime } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

/** A tool prints the paths which the other panes are reading. The last three matches
 * are theirs, though all twelve of this pane's own last lines are still in sight. */
const home = "/shop";
const lines = (id: string): string[] => Array.from({ length: 12 }, (_, i) => `The ${id} shipment has its own address for route ${i}`);
const paths = (id: string): string[] => ["one", "two", "three"].map((part) => `${home}/packages/${id}/${part}/warehouse/inventory/manifest.md`);
const agents = AGENTS.filter((agent) => agent.records);

function trial(agent: Agent, count: number) {
  const all = Array.from({ length: count }, (_, i) => `${home}/order-${i}.jsonl`), [a, b] = all as [string, string];
  const shown = (file: string): string[] => file === a ? lines("alpha") : [`Work on ${file}`, ...paths(file)];
  const typed: [string, Input][] = [];
  let terminal = shown(a), draft = "", proof: Claim, status: Status = "idle", pid = 1, calls = 0;
  const files: Records = {
    ...agent.records!, of: async () => all, mark: async () => "0",
    own: async () => proof,
    read: async (file) => { calls++; return { runs: { model: { id: "old", name: "Old" }, effort: "high" }, shown: shown(file), entries: [{ type: "text", text: file, at: 1, id: "1" }], before: null, after: "2" }; },
    about: async (file) => ({ folder: home, resume: file, title: file, at: 1 }),
    // a reader that tells the lines by themselves is asked for those
    ...agent.records!.known && { known: async (file) => shown(file) },
  };
  delete files.work;
  const none = (): never => { throw new Error("Only reads and keys"); };
  const runtime: Runtime = {
    kind: "herdr-core", read: none, change: none, open: none, watched: none, seen: none,
    running: async () => ({ folder: home, session: null, processes: [{ pid, argv: [agent.id] }] }),
    state: async () => ({ agent: agent.id, mark: String(typed.length), since: null, status }),
    screen: async () => terminal.join("\n"), history: async () => terminal.join("\n"),
    type: async (pane, input) => {
      typed.push([pane, input]);
      draft = "text" in input ? input.text : "";
      if (!draft) status = "idle";
    },
  };
  const original = { ...agent };
  // Use the real record selection and delivery paths with deterministic controls.
  // The programs' individual escape sequences are tested with their recordings.
  Object.assign(agent, {
    records: files, input: (screen) => screen === "Loading" ? null : draft ? "draft" : "empty", typed: () => draft, written: () => draft, stop: () => "esc",
    question: () => status === "blocked" ? { text: "Proceed?", about: null, many: false, write: false, options: [{ id: "yes", label: "Yes", detail: null }] } : null,
    press: () => ({ at: "yes", key: "y", last: true }),
    models: { list: async () => [{ id: "small", name: "Small", usual: null, efforts: [] }], change: () => ({ words: "/model small", done: /Model: small/ }) },
  } satisfies Partial<Agent>);
  return {
    a, b, typed, runtime, calls: () => calls, state: (next: Status) => { status = next; }, prove: (file?: Claim) => { proof = file; },
    quote: () => { terminal = [...shown(a), ...all.slice(1).flatMap(paths)]; },
    shows: (text: string) => { terminal = text.split("\n"); }, resume: () => { terminal = shown(b); }, restart: () => { pid++; }, restore: () => {
      for (const key of ["question", "press", "input", "typed", "written", "models", "stop"] as const) if (!(key in original)) delete agent[key];
      Object.assign(agent, original);
    },
  };
}

for (const agent of agents) {
  it(`${agent.id} keeps the conversation its process names even at rest, and changes immediately with it`, async () => {
    const t = trial(agent, 3);
    try {
      const chats = new Chats(t.runtime);
      t.prove(t.a);
      t.quote();
      for (const at of [chats, new Chats(t.runtime)]) {
        expect((await at.find("p")).chat).toMatchObject({ record: t.a, sure: true });
        expect((await at.called("p"))?.record).toBe(t.a);
        expect((await at.last("p", false)).entries[0]).toMatchObject({ text: t.a });
      }
      t.state("working");
      t.prove(t.b);
      expect((await chats.find("p")).chat).toMatchObject({ record: t.b, sure: true });
      t.prove({ begun: t.a });
      expect(await chats.read("p")).toMatchObject({ entries: [], conversation: nameOf(t.a) });
      t.prove({ begun: t.b });
      expect(await chats.hasLeft("p", nameOf(t.a))).toBe(true);
      t.prove(t.a);
      expect((await chats.find("p")).chat?.record).toBe(t.a);
      expect(t.calls()).toBeLessThan(6);
    } finally { t.restore(); }
  });

  for (const count of [2, 3, 10]) it(`${agent.id}: a quote in one of ${count} panes cannot read or send as another even after a host restart`, async () => {
    const t = trial(agent, count);
    try {
      const chats = new Chats(t.runtime);
      expect((await chats.find("p")).chat?.record).toBe(t.a);
      t.quote();
      for (const at of [chats, new Chats(t.runtime)]) {
        const view = await at.find("p");
        expect(view.chat?.sure).not.toBe(true);
        expect(view.chat?.record ?? t.a).toBe(t.a);
        expect(await at.called("p")).toBeNull();
        expect((await at.last("p", false)).entries).toEqual([]);
        const questions = new Questions(t.runtime, at), talk = new Talk(t.runtime, questions, at, new Receipts(null), new Turns());
        // A, the tempting B, no known conversation, a model change, an answer and two stops.
        const conversation = nameOf(t.a);
        t.state("idle");
        const request = () => crypto.randomUUID();
        for (const target of [conversation, nameOf(t.b)]) {
          const out = await talk.message("p", { request: request(), text: "ship it", conversation: target, files: [] });
          expect(out.result).toBe("refused");
        }
        const program = (await at.program("p"))!;
        expect((await talk.model("p", { request: request(), program, conversation, model: "small" })).result).toBe("refused");
        t.state("blocked");
        const question = (await questions.look("p"))!.question!.id;
        questions.shownFor = () => 1_000;
        expect((await talk.answer("p", { request: request(), conversation, question, options: ["yes"], text: null })).result).toBe("refused");
        t.state("working");
        for (const target of [conversation, nameOf(t.b)]) {
          expect((await talk.stop("p", { request: request(), conversation: target })).result).toBe("refused");
        }
        expect(t.typed).toEqual([]);
        // With no record shown, the person is addressing this very terminal.
        // It can be written to, without a receipt naming either record.
        t.state("idle");
        const sent = await talk.message("p", { request: request(), conversation: null, text: "ship it", files: [] });
        expect(sent.result).toBe("delivered");
        expect("place" in sent && sent.place).toBeFalsy();
        expect(t.typed.splice(0)).toEqual([["p", { text: "ship it" }], ["p", { key: "enter" }]]);
      }
      t.restart();
      t.resume();
      expect((await chats.find("p")).chat).toMatchObject({ record: t.b, sure: true });
    } finally { t.restore(); }
  });
}

it("goes by a hook that every program in the pane has only as far as the screen or the program itself has borne it out", async () => {
  const agent = AGENTS.find(({ id }) => id === "claude")!, t = trial(agent, 2);
  try {
    const running = t.runtime.running.bind(t.runtime), found = async (chats: Chats): Promise<unknown> => { const { chat, disputed } = await chats.find("p"); return disputed ? null : chat && [chat.record, chat.sure]; };
    let hint = t.a;
    agent.records!.reported = async () => ({ hint });
    t.runtime.running = async (pane) => ({ ...await running(pane), report: { agent: agent.id, source: `herdr:${agent.id}`, kind: "id", value: "told" } });
    const chats = new Chats(t.runtime), looks = async (): Promise<unknown[]> => [await found(chats), await found(new Chats(t.runtime))];
    t.prove(t.a);
    expect(await looks()).toEqual([[t.a, true], [t.a, true]]);
    // what the program itself says cannot be read for a moment, and a long output comes
    t.prove();
    expect(await looks()).toEqual([[t.a, true], [t.a, true]]);
    t.shows("a long output\nof which no record has a line yet");
    expect(await looks()).toEqual([[t.a, true], [t.a, false]]);
    // a program in the pane tells of itself, and the screen shows what it did before
    hint = t.b;
    t.shows(lines("alpha").join("\n"));
    expect(await looks()).toEqual([[t.a, true], null]);
    // or the pane went there
    t.resume();
    expect(await looks()).toEqual([[t.b, true], [t.b, true]]);
    // nobody looked for a while, in which it may have gone on elsewhere without a word
    setSystemTime(Date.now() + 4_000);
    t.shows("a long output\nof which no record has a line yet");
    expect(await found(chats)).toEqual([t.b, false]);
  } finally { setSystemTime(); t.restore(); }
});

it("shows nothing of the conversation before while Gemini still names that over the empty screen of a new one, and has the new one with its first words", async () => {
  const agent = AGENTS.find(({ id }) => id === "gemini")!, t = trial(agent, 2);
  try {
    const chats = new Chats(t.runtime);
    t.prove(t.a);
    expect((await chats.find("p")).chat).toMatchObject({ record: t.a, sure: true });
    // its list of what was typed may lack the /clear, where another one wrote it at once
    const screen = async (name: string): Promise<string> => Bun.stripANSI(await Bun.file(join(import.meta.dir, `../agents/gemini/recordings/0.74.1-${name}.ansi`)).text());
    t.shows(await screen("first"));
    expect(await chats.find("p")).toMatchObject({ chat: null, unsaid: true });
    expect(await chats.read("p")).toMatchObject({ conversation: null, entries: [] });
    expect([await chats.hasLeft("p", nameOf(t.a)), await chats.hasLeft("p", null)]).toEqual([true, false]);
    // it asks something before it has answered a word, and its own line is gone
    t.prove(t.b);
    t.shows(await screen("ask-filled"));
    expect((await chats.find("p")).chat).toMatchObject({ record: t.b, sure: true });
    expect([await chats.hasLeft("p", nameOf(t.b)), await chats.hasLeft("p", nameOf(t.a))]).toEqual([false, true]);
  } finally { t.restore(); }
});

it("rejects the last write if the foreground program has gone or changed, even with the same file name", async () => {
  const t = trial(agents[0]!, 2);
  try {
    const chats = new Chats(t.runtime), state = t.runtime.state.bind(t.runtime);
    t.prove(t.a);
    const { conversation } = (await chats.find("p")).chat!, before = async (pane: string) => state(pane);
    t.runtime.state = async () => null;
    expect(await chats.hasLeft("p", conversation!)).toBe(true);
    t.runtime.state = async () => ({ agent: "dsh-tui", status: "idle", mark: "", since: null });
    expect(await chats.hasLeft("p", conversation!)).toBe(true);
    t.runtime.state = before;
    t.restart();
    expect(await chats.hasLeft("p", conversation!)).toBe(true);
    t.prove();
    expect(await chats.hasLeft("p", conversation!)).toBe(true);
  } finally { t.restore(); }
});

it.each([true, false])("a read overtaking the final check matters only for a different selection (same: %s)", async (same) => {
  const t = trial(agents[0]!, 2);
  try {
    const chats = new Chats(t.runtime);
    t.prove(t.a);
    const { conversation } = (await chats.find("p")).chat!;
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<string>();
    let first = true;
    agents[0]!.records!.own = async () => {
      if (!first) return same ? t.a : t.b;
      first = false;
      entered.resolve();
      return resume.promise;
    };
    const left = chats.hasLeft("p", conversation);
    await entered.promise;
    await chats.read("p");
    resume.resolve(t.a);
    expect(await left).toBe(!same);
    expect(chats.selection("p")).toBe(nameOf(same ? t.a : t.b));
  } finally { t.restore(); }
});

it("keeps the last confirmed page through a brief loss and lets the terminal alone take Stop and an answer", async () => {
  const t = trial(agents[0]!, 2);
  try {
    const chats = new Chats(t.runtime), q = new Questions(t.runtime, chats);
    const talk = new Talk(t.runtime, q, chats, new Receipts(null), new Turns());
    t.prove(t.a);
    const first = await chats.read("p");
    t.prove();
    expect(await chats.read("p")).toEqual(first);
    const next = await chats.read("p", { conversation: first.conversation!, after: "3" });
    expect(next).toEqual({ from: "record", conversation: first.conversation, entries: [], before: null, after: "3", fresh: false, program: first.program });
    expect(await chats.hasLeft("p", first.conversation)).toBe(true);
    t.state("working");
    expect((await talk.stop("p", { request: crypto.randomUUID(), conversation: first.conversation! })).result).toBe("delivered");
    expect(t.typed.splice(0)).toEqual([["p", { key: "esc" }]]);
    t.prove(t.a);
    expect(await chats.read("p")).toEqual(first);
    t.prove(null);
    const waiting = (await chats.marks(["p"])).get("p");
    setSystemTime(Date.now() + 4_000);
    expect((await chats.marks(["p"])).get("p")).not.toBe(waiting);
    expect((await chats.read("p")).from).toBe("screen");
    t.state("working");
    expect((await talk.stop("p", { request: crypto.randomUUID() })).result).toBe("delivered");
    t.state("blocked");
    const question = (await q.look("p"))!.question!.id;
    q.shownFor = () => 1_000;
    expect((await talk.answer("p", { request: crypto.randomUUID(), question, options: ["yes"], text: null })).result).toBe("delivered");
    expect(t.typed).toEqual([["p", { key: "esc" }], ["p", { key: "y" }]]);
  } finally { setSystemTime(); t.restore(); }
});

it("keeps a new Codex thread's name through its first write and later segments, within its own store", () => {
  const id = crypto.randomUUID(), own = nameOf(`/store#${id}`), at = `/store/sessions/2026/12/28/rollout-2026-12-28T02-00-01-${id}`;
  expect(nameOf(at + ".jsonl")).toBe(own);
  expect(nameOf(`${at}_${crypto.randomUUID()}.jsonl`)).toBe(own);
  expect(nameOf(at.replace("/store/", "/copy/") + ".jsonl")).not.toBe(own);
});

it.each(["late", "crowded", "launcher", "gap", "terminal", "last change"])("a first message waits for the new program's input line (%s)", async (start) => {
  const agent = agents.find((one) => one.id === "omo")!, t = trial(agent, 2);
  try {
    const chats = new Chats(t.runtime), talk = new Talk(t.runtime, new Questions(t.runtime, chats), chats, new Receipts(null), new Turns());
    let looks = 0;
    t.runtime.history = async () => "";
    if (start === "gap") t.prove({ begun: t.a });
    if (start === "crowded" || start === "terminal") t.prove(null);
    t.runtime.screen = async () => {
      ++looks;
      if (start === "launcher" && looks === 1) t.restart();
      if (start === "gap" && looks === 1) t.prove(null);
      if (looks === 3 && start !== "terminal" && start !== "last change") t.prove({ begun: t.a });
      if (looks === 5 && start === "last change") t.restart();
      return looks < 3 && start !== "gap" ? "Loading" : "";
    };
    const given = { agent: agent.id, request: crypto.randomUUID(), text: "First order", files: [] };
    const receipt = await talk.first("p", given, new AbortController().signal);
    if (start === "last change") {
      expect(receipt).toMatchObject({ result: "refused", why: "conversation" });
      expect(t.typed).toEqual([]);
    } else {
      expect(receipt.result).toBe("delivered");
      expect(t.typed).toEqual([["p", { text: given.text }], ["p", { key: "enter" }]]);
      expect(chats.selection("p")).toBe(start === "terminal" ? "" : nameOf(t.a));
    }
  } finally { t.restore(); }
});

for (const agent of agents) it(`${agent.id}: the first message belongs only to the program, process and conversation that began`, async () => {
  for (const change of ["conversation", "pid", "program", "none"] as const) {
    const t = trial(agent, 2);
    try {
      const chats = new Chats(t.runtime), talk = new Talk(t.runtime, new Questions(t.runtime, chats), chats, new Receipts(null), new Turns());
      t.prove({ begun: t.a });
      const screen = t.runtime.screen.bind(t.runtime);
      let looks = 0;
      t.runtime.screen = async (pane) => {
        if (++looks === 1 && change === "conversation") t.prove({ begun: t.b });
        if (looks === 2 && change === "pid") t.restart();
        return screen(pane);
      };
      const given = { agent: change === "program" ? "another" : agent.id, request: crypto.randomUUID(), text: "Only for the new agent", files: [] };
      const receipt = await talk.first("p", given, new AbortController().signal);
      if (change === "none") {
        expect(receipt.result).toBe("delivered");
        expect(t.typed).toEqual([["p", { text: given.text }], ["p", { key: "enter" }]]);
      } else {
        expect(receipt).toMatchObject({ result: "refused", why: "conversation" });
        expect(t.typed).toEqual([]);
      }
    } finally { t.restore(); }
  }
});

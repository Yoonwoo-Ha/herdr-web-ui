import { expect, it } from "bun:test";
import { entitiesIn, type Entity, Event, type OwnChrome, type Question } from "../wire/v1.ts";
import type { Chromes } from "./chromes.ts";
import { createNext, type Host, type Until } from "./index.ts";
import type { Runtime } from "./runtime.ts";

const MINE: OwnChrome = { id: "c1", name: "MacBook", is: "ready", panes: [] }, AT = "macbook";
const ASKED: Question = { kind: "question", id: "my Chrome 1", pane: "p", asked: 7, text: "", about: "https://shop.test/", topic: "MacBook", tool: "my Chrome", options: [{ id: "yes", label: "Yes", detail: null }, { id: "no", label: "No", detail: null }], many: false, write: false };

const OFFER = { chrome: "c2", hash: "#my-chrome=x", code: "ABCD-EFGH", ms: 600_000 };

/** This PC, whose agent in the pane `p` works, and what was done with the Chromes of its person. */
function ovis({ has = true, extension = false } = {}) {
  const done: unknown[][] = [], does = (what: string) => (...given: unknown[]): boolean => { done.push([what, ...given]); return given[0] !== "another"; };
  let asked: Question | undefined, isThere = true, ends = (): void => undefined, held = 0;
  /** the right to a request, which `ends` takes away */
  const until: Until = (end) => { held += 1; ends = end; return () => { held -= 1; }; };
  const chromes: Chromes = {
    browsers: [{ id: "chrome", name: "Chrome" }, { id: "aside", name: "Aside" }],
    shown: () => [MINE], computers: async () => [{ at: AT, name: "MacBook", detail: null }],
    begins: async (at, access?: AbortSignal, browser?: string) => { if (at === "slow") ends(); if (access?.aborted) return null; done.push(["begins", at, ...browser ? [browser] : []]); return at === AT ? MINE.id : null; },
    extension, /** the second time whoever asks has lost the right to it meanwhile */ offers: async () => { done.push(["offers"]); if (done.length > 1) ends(); return OFFER; },
    again: does("again"), withdraws: does("withdraws"), leaves: (id) => { if (id === "stuck") throw new Error("nothing can be written"); return does("leaves")(id); }, forbids: does("forbids"), pauses: does("pauses"), opens: does("opens"), asked: (pane) => pane === "p" ? asked : undefined,
    answers: (question, said) => { done.push(["answers", question, said]); const was = asked?.id === question; if (was) asked = undefined; return was; },
  };
  const host = { usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => undefined, access: () => "all", finish: () => undefined, muted: () => false, mute() {}, typed() {}, seen() {}, server: () => undefined, others: () => [], ask: async () => new Response(), ...has && { chromes } } as unknown as Host;
  const none = (): never => { throw new Error("Nothing is typed there, nor read from its screen"); };
  const runtime: Runtime = {
    kind: "herdr", state: none, screen: none, history: none, type: none, running: none, open: none, change: none, watched: none, seen: none,
    read: async () => { if (!isThere) throw new Error("gone"); return { version: "1", workspaces: [{ kind: "workspace", id: "w", name: "shop", panes: ["p"], tabs: ["t"] }], tabs: [{ kind: "tab", id: "t", name: null, shape: { pane: "p" }, alone: null }], panes: [{ kind: "pane", id: "p", agent: { id: "claude", name: "Claude Code" }, status: "working", since: 3, given: null, titled: "Fix", terminal: "1", folder: "/shop" }], marks: new Map([["p", "1"]]) }; },
  };
  const next = createNext(runtime, null, host);
  /** `person`: one for sure. `types`: it may use this PC. `ends`: until what it says is here. */
  const ask = async (path: string, method: string, body?: unknown, { person = true, types = true, ends: late = false, signal }: { person?: boolean; types?: boolean; ends?: boolean; signal?: AbortSignal } = {}): Promise<unknown[]> => {
    const sent = JSON.stringify(body), given = late ? new ReadableStream({ pull(stream) { ends(); stream.enqueue(new TextEncoder().encode(sent)); stream.close(); } }, { highWaterMark: 0 }) : sent;
    const answer = (await next.fetch(new Request(`http://pc${path}`, { method, ...signal && { signal }, ...body !== undefined && { body: given, duplex: "half" } } as RequestInit), until, null, types, person))!, text = await answer.text();
    expect([path, body, held]).toEqual([path, body, 0]);
    return [answer.status, ...text ? [JSON.parse(text)] : []];
  };
  return {
    done, ask, asks: (question: Question | undefined) => { asked = question; }, falls: () => { isThere = false; },
    all: async (): Promise<Entity[]> => {
      const reader = (await next.fetch(new Request("http://pc/v1/events")))!.body!.getReader(), first = Event.parse(JSON.parse(new TextDecoder().decode((await reader.read()).value).replace("data: ", "")));
      await reader.cancel();
      return first.type === "all" ? entitiesIn(first.entities) : [];
    },
  };
}
const error = (code: string) => ({ error: { code, message: expect.any(String) } });

it("tells whoever uses this PC which computers have a Chrome to connect, and has a person alone connect one or end that", async () => {
  const { ask, done } = ovis(), program = { person: false };
  expect(await ask("/v1/chromes", "GET", undefined, program)).toEqual([200, { computers: [{ at: AT, name: "MacBook", detail: null }], browsers: [{ id: "chrome", name: "Chrome" }, { id: "aside", name: "Aside" }] }]);
  expect(await ask("/v1/chromes", "GET", undefined, { person: false, types: false })).toEqual([403, error("person_only")]);
  for (const change of [{ do: "begin", at: AT }, { do: "again", chrome: "c1" }, { do: "leave", chrome: "c1" }, { do: "withdraw", chrome: "c1" }, { do: "forbid", chrome: "c1", pane: "p" }, { do: "pause", chrome: "c1" }, { do: "resume", chrome: "c1" }, { do: "always", chrome: "c1" }, { do: "asks", chrome: "c1" }]) expect(await ask("/v1/chromes", "POST", change, program)).toEqual([403, error("person_only")]);
  expect(done).toEqual([]);
  expect(await ask("/v1/chromes", "POST", { do: "begin", at: AT })).toEqual([200, { chrome: "c1" }]);
  for (const change of [{ do: "again", chrome: "c1" }, { do: "forbid", chrome: "c1", pane: "p" }, { do: "withdraw", chrome: "c1" }, { do: "leave", chrome: "c1" }]) expect(await ask("/v1/chromes", "POST", change)).toEqual([204]);
  expect(done).toEqual([["begins", AT], ["again", "c1"], ["forbids", "c1", "p"], ["withdraws", "c1"], ["leaves", "c1"]]);
  // another browser there than Chrome, and one that nobody knows here
  expect(await ask("/v1/chromes", "POST", { do: "begin", at: AT, browser: "aside" })).toEqual([200, { chrome: "c1" }]);
  expect(await ask("/v1/chromes", "POST", { do: "begin", at: AT, browser: "lynx" })).toEqual([404, error("not_found")]);
  expect(done.splice(5)).toEqual([["begins", AT, "aside"]]);
  for (const change of [{ do: "begin", at: "elsewhere" }, { do: "again", chrome: "another" }, { do: "leave", chrome: "another" }, { do: "withdraw", chrome: "another" }, { do: "forbid", chrome: "another", pane: "p" }]) expect(await ask("/v1/chromes", "POST", change)).toEqual([404, error("not_found")]);
  for (const [change, status] of [["pause", "c1"], ["resume", "c1"], ["pause", "another"]].map(([does, chrome]) => [{ do: does, chrome }, chrome === "c1" ? 204 : 404] as const)) expect((await ask("/v1/chromes", "POST", change))[0]).toBe(status);
  expect(done.splice(-3)).toEqual([["pauses", "c1", true], ["pauses", "c1", false], ["pauses", "another", true]]);
  for (const [does, chrome, status] of [["always", "c1", 204], ["asks", "c1", 204], ["always", "another", 404]] as const) expect((await ask("/v1/chromes", "POST", { do: does, chrome }))[0]).toBe(status);
  expect(done.splice(-3)).toEqual([["opens", "c1", true], ["opens", "c1", false], ["opens", "another", true]]);
  // its key is there still, and they read that it is not done
  expect(await ask("/v1/chromes", "POST", { do: "leave", chrome: "stuck" })).toEqual([500, error("failed")]);
  for (const change of [null, {}, { do: "begin" }, { do: "forbid", chrome: "c1" }, { do: "leave" }]) expect(await ask("/v1/chromes", "POST", change)).toEqual([400, error("invalid")]);
  expect([await ask("/v1/chromes", "PUT", {}), await ovis({ has: false }).ask("/v1/chromes", "GET")]).toEqual([[405, error("method_not_allowed")], [404, error("not_found")]]);
});

it("shows an agent that wants to work there as one that waits, with what its person is asked, until they have said it", async () => {
  const { all, asks, falls, ask } = ovis(), shown = async () => { const list = await all(); return { pane: list.find(({ kind }) => kind === "pane"), question: list.find(({ kind }) => kind === "question"), chromes: list.find((one) => one.kind === "pc")!.chromes }; };
  expect(await shown()).toMatchObject({ pane: { status: "working", since: 3 }, chromes: [MINE] });
  expect((await shown()).question).toBeUndefined();
  asks(ASKED);
  // neither its screen nor its keys have anything to do with it
  await ask("/v1/chromes", "POST", { do: "again", chrome: "c1" });
  expect(await shown()).toMatchObject({ pane: { status: "blocked", since: 7 }, question: ASKED });
  falls();
  await ask("/v1/chromes", "POST", { do: "again", chrome: "c1" });
  expect(await shown()).toMatchObject({ pane: { status: "blocked", since: 7 }, question: ASKED });
  asks(undefined);
  await ask("/v1/chromes", "POST", { do: "again", chrome: "c1" });
  expect(await shown()).toMatchObject({ pane: { status: "working", since: 3 }, question: undefined });
});

it("takes the yes to that of a person alone, once, and says so where it is not asked any more", async () => {
  const { ask, asks, done } = ovis(), press = () => crypto.randomUUID();
  const says = (options: string[], request = press(), more: { person?: boolean } = {}, also: object = {}) => ask("/v1/panes/p/answer", "POST", { request, question: ASKED.id, options, text: null, ...also }, more);
  asks(ASKED);
  // an agent would let itself in
  const [one, two, three] = [press(), press(), press()];
  expect(await says(["yes"], one, { person: false })).toEqual([200, { request: one, result: "refused", why: "failed" }]);
  for (const options of [[], ["Yes"], ["maybe"], ["yes", "no"], ["yes", "yes"]]) expect([options, await says(options)]).toEqual([options, [400, error("invalid")]]);
  // nor is it one to go back to the question before, or to write something
  for (const also of [{ back: true }, { text: "yes, but not my mail" }]) expect([also, await says(["yes"], press(), {}, also)]).toEqual([also, [400, error("invalid")]]);
  expect(done).toEqual([]);
  // the same press again, as its answer was lost
  for (let i = 0; i < 2; i++) expect(await says(["yes"], two)).toEqual([200, { request: two, result: "delivered" }]);
  expect(await says(["no"], three)).toEqual([200, { request: three, result: "gone", now: null }]);
  asks(ASKED);
  expect(await says(["always"])).toMatchObject([200, { result: "delivered" }]);
  expect(done).toEqual([["answers", ASKED.id, "yes"], ["answers", ASKED.id, "no"], ["answers", ASKED.id, "always"]]);
});

it("does nothing for a device whose access ends while what it says is on its way, or while that is begun", async () => {
  const { ask, asks, done } = ovis(), request = crypto.randomUUID();
  asks(ASKED);
  for (const change of [{ do: "begin", at: AT }, { do: "again", chrome: "c1" }, { do: "leave", chrome: "c1" }, { do: "forbid", chrome: "c1", pane: "p" }]) expect([change, await ask("/v1/chromes", "POST", change, { ends: true })]).toEqual([change, [403, error("revoked")]]);
  expect(await ask("/v1/chromes", "POST", { do: "begin", at: "slow" })).toEqual([403, error("revoked")]);
  // nor for one of another PC, which has let go of its request then
  expect(await ask("/v1/chromes", "POST", { do: "begin", at: AT }, { signal: AbortSignal.abort() })).toEqual([403, error("revoked")]);
  expect(await ask("/v1/panes/p/answer", "POST", { request, question: ASKED.id, options: ["yes"], text: null }, { ends: true })).toEqual([200, { request, result: "refused", why: "failed" }]);
  expect(done).toEqual([]);
});

it("a Chrome may come by itself where this PC has that, once a person offers it, and nobody else", async () => {
  const none = ovis(), { ask, done } = ovis({ extension: true });
  expect([await none.ask("/v1/chromes", "GET"), await none.ask("/v1/chromes", "POST", { do: "offer" }), none.done]).toMatchObject([[200, { computers: [{ at: AT }] }], [404, error("not_found")], []]);
  expect((await none.ask("/v1/chromes", "GET"))[1]).not.toHaveProperty("extension");
  expect(await ask("/v1/chromes", "GET")).toMatchObject([200, { extension: true }]);
  expect([await ask("/v1/chromes", "POST", { do: "offer" }, { person: false }), done]).toEqual([[403, error("person_only")], []]);
  expect(await ask("/v1/chromes", "POST", { do: "offer" })).toEqual([200, OFFER]);
  expect(await ask("/v1/chromes", "POST", { do: "offer" })).toEqual([403, error("revoked")]);
});

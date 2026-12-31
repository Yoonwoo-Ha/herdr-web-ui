import { expect, it, spyOn } from "bun:test";
import { fc } from "../protocol/property.test-helpers.ts";
import { type Entity, type Event, keyOf, type Pc, type Workspace } from "../wire/v1.ts";
import { createNext, type Host, type Next } from "./index.ts";
import { List } from "./list.ts";
import { Pulls } from "./pulls.ts";
import type { Runtime } from "./runtime.ts";

/** Each word that only the sign-in of a PC at GitHub can tell has this in it. */
const TOLD = "by-gh";
const word = fc.string({ maxLength: 6 }).map((more) => `${TOLD}${more}`);
const pull = fc.record({ number: fc.integer({ min: 1, max: 99_999 }), url: word.map((repo) => `https://github.com/acme/${encodeURIComponent(repo)}/pull/7`), title: word, state: fc.constantFrom("failing", "changes", "pending", "open", "draft", "merged", "closed") }) satisfies fc.Arbitrary<NonNullable<Workspace["pulls"]>[number]>;
/** What becomes known of a workspace, of this PC or of the one behind it. */
const step = fc.record({ behind: fc.boolean(), at: fc.nat(1), pulls: fc.option(fc.array(pull, { maxLength: 3 }), { nil: undefined }), base: fc.option(word, { nil: undefined }) });

const opened = (behind: boolean): Workspace[] => [0, 1].map((at) => ({ kind: "workspace", id: `w${at}`, name: behind ? "there" : "here", branch: "feat/cart", panes: [], tabs: [] }));
const desk: Pc = { kind: "pc", name: "desk", runtime: "herdr", version: "1", problem: null, workspaces: ["w0", "w1"] };
const bare = (entities: ReadonlyMap<string, Entity>): Entity[] => [...entities.values()].map((entity) => { if (entity.kind !== "workspace") return entity; const { pulls: _pulls, base: _base, ...rest } = entity; return rest; });

/** What somebody hears of each PC, over a request or a WebSocket, and all of it as it came. */
async function hears(next: Next, types: boolean, socket: boolean) {
  const heard = { text: "", watch: new Set<unknown>(), of: new Map<string | undefined, Map<string, Entity>>(), leave: (): void => {} }, decoder = new TextDecoder();
  const hear = (part: Uint8Array): void => {
    const text = decoder.decode(part);
    heard.text += text;
    if (!text.startsWith("data: ")) return;
    const event = JSON.parse(text.slice("data: ".length)) as Event;
    if (event.type === "away") return;
    const known = event.type === "all" ? new Map<string, Entity>() : heard.of.get(event.pc)!;
    if (event.type === "all") heard.watch.add(event.watch); else for (const key of event.gone) known.delete(key);
    for (const entity of event.type === "all" ? event.entities : event.put) known.set(keyOf(entity), entity);
    heard.of.set(event.pc, known);
  };
  if (socket) {
    const wired = next.socket(new URL("http://pc/v1/events?others"), types)!;
    wired.bind({ send(part) { hear(part as Uint8Array); queueMicrotask(() => wired.message("more")); }, close() {} });
    heard.leave = () => wired.close();
  } else {
    const reader = (await next.fetch(new Request("http://pc/v1/events?others"), undefined, null, types))!.body!.getReader();
    void (async () => { for (let part; !(part = await reader.read()).done;) hear(part.value); })();
    heard.leave = () => void reader.cancel();
  }
  return heard;
}

it("tells a device that may only watch of no pull request, of this PC or of one behind it, however it listens and whenever one comes, and of all else what the others hear (#8987)", async () => {
  const known = new Map<string, Pick<Workspace, "pulls" | "base">>();
  using _place = spyOn(Pulls.prototype, "place").mockImplementation((workspaces) => workspaces.map((one) => ({ ...one, ...known.get(one.id) })));
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 5 }), fc.boolean(), async (steps, socket) => {
    known.clear();
    const here = opened(false), there = opened(true), encoder = new TextEncoder();
    const runtime = { kind: "herdr", read: async () => ({ version: "1", workspaces: here.map((one) => ({ ...one })), tabs: [], panes: [], marks: new Map() }) } as unknown as Runtime, list = new List(runtime, "here");
    let say: (event: Event) => void = () => {};
    const host = { usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => undefined, access: () => "all", finish: () => undefined, muted: () => false, server: () => undefined, others: () => [{ id: "b", name: "desk" }], ask: async () => new Response(new ReadableStream<Uint8Array>({ start(stream) { say = (event) => stream.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)); say({ type: "all", entities: [desk, ...there] }); } })) } as unknown as Host;
    const next = createNext(runtime, null, host, undefined, undefined, list), [drives, watches] = await Promise.all([hears(next, true, socket), hears(next, false, socket)]);
    const nameOf = (one: typeof drives, behind: boolean, at: number): string | undefined => { const workspace = one.of.get(behind ? "b" : undefined)?.get(`workspace:w${at}`); return workspace?.kind === "workspace" ? workspace.name : undefined; };
    /** Both have heard so far, or it never comes. */
    const both = async (behind: boolean, at: number, name: string): Promise<void> => { for (const end = Date.now() + 10_000; [drives, watches].some((one) => nameOf(one, behind, at) !== name); await Bun.sleep(0)) if (Date.now() > end) throw new Error(`Nobody was told of ${name}`); };
    try {
      await both(false, 1, "here");
      await both(true, 1, "there");
      for (const [n, { behind, at, pulls, base }] of steps.entries()) {
        const now = { ...pulls && { pulls }, ...base !== undefined && { base } }, name = `${n}`;
        if (behind) say({ type: "change", put: [there[at] = { ...opened(true)[at]!, name, ...now }], gone: [] });
        else { here[at] = { ...here[at]!, name }; known.set(`w${at}`, now); await list.news(); }
        await both(behind, at, name);
        // who drives it hears each word of it
        expect(drives.of.get(behind ? "b" : undefined)!.get(`workspace:w${at}`)).toMatchObject({ name, ...now });
        for (const pc of [undefined, "b"]) expect([...watches.of.get(pc)!.values()]).toEqual(bare(drives.of.get(pc)!));
      }
      expect(watches.text).not.toContain(TOLD);
      expect([[...watches.watch], [...drives.watch]]).toEqual([[true], [undefined]]);
    } finally { drives.leave(); watches.leave(); await next.stop(); }
  }), { numRuns: 60, examples: [false, true].flatMap((behind) => [false, true].map((socket) => [[{ behind, at: 0, pulls: [{ number: 7, url: `https://github.com/acme/${TOLD}/pull/7`, title: `${TOLD} title`, state: "open" as const }], base: `${TOLD}/main` }], socket] as [{ behind: boolean; at: number; pulls: { number: number; url: string; title: string; state: "open" }[]; base: string }[], boolean])) });
}, 60_000);

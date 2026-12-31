import { expect, test } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { type Entity, keyOf, type Pane, type Tab, type Workspace } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), localStorage: globalThis.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} }, location: globalThis.location ?? new URL("http://localhost/next/"), innerWidth: 1280 });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { foundIn } = await import("./found.ts"), { panesOf, tabOf, workspacesOf } = await import("../pcs.ts");

interface One { title: string; agent: boolean; /** In the tab of the one before it, else in one of its own, by this name. */ beside?: boolean; tab?: string | null | undefined }
/** Workspaces of one PC by their names, each with its panes; `linked` ones are worktrees of the first. */
type Space = { name: string; linked: boolean; front: number; panes: One[] };

function pcOf(address: string, spaces: readonly Space[]): PcView {
  const entities: Entity[] = [{ kind: "pc", name: "box", runtime: "herdr", version: "1", problem: null, workspaces: spaces.map((_, at) => `w${at}`) }];
  spaces.forEach(({ name, linked, front, panes }, at) => {
    const ids = panes.map((_, n) => `w${at}p${n}`), tabs: Tab[] = [];
    panes.forEach(({ title, agent, beside, tab }, n) => {
      const before = tabs.at(-1), shape = { pane: ids[n]! };
      if (beside && before) before.shape = { split: "right", share: .5, first: before.shape, second: shape }; else tabs.push({ kind: "tab", id: `${ids[n]!}t`, name: tab ?? null, shape, alone: null });
      entities.push({ kind: "pane", id: ids[n]!, title, folder: "/", status: agent ? "idle" : "unknown", agent: agent ? { id: "pi", name: "Pi" } : null } as Pane);
    });
    entities.push(...tabs, { kind: "workspace", id: `w${at}`, name, panes: ids, tabs: tabs.map(({ id }) => id), front: ids[front % ids.length], repo: { id: "shop", linked: linked && at > 0 } } as Workspace);
  });
  return { id: address || null, address, name: "box", connection: "live", brief: false, seen: 1, watch: false, entities: new Map(entities.map((one) => [keyOf(one), one])) };
}

const NAMES = ["로그", "로그인 고치기", "build", "Build 2", "bun run dev", "dev", "결제 서버", "a", "A b", "ログ", "日志 1", "🚀 ship"];
const one: fc.Arbitrary<One> = fc.record({ title: fc.constantFrom(...NAMES), agent: fc.boolean(), beside: fc.boolean(), tab: fc.option(fc.constantFrom(...NAMES)) });
const space: fc.Arbitrary<Space> = fc.record({ name: fc.constantFrom("shop", "api", "환불 화면"), linked: fc.boolean(), front: fc.nat(3), panes: fc.array(one, { minLength: 1, maxLength: 4 }) });
const pcs = fc.array(fc.array(space, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 2 });
/** What somebody types: some letters of a name, or all of it, large or small. */
const typed = fc.record({ of: fc.constantFrom(...NAMES), from: fc.nat(8), many: fc.integer({ min: 1, max: 12 }), large: fc.boolean() }).map(({ of, from, many, large }) => {
  const signs = Array.from(of), at = from % signs.length, part = signs.slice(at, at + many).join("").trim() || of;
  return large ? part.toUpperCase() : part;
});
/** The panes somebody was in, the last one first, by their places among all there are. */
const looked = fc.array(fc.nat(40), { maxLength: 6 });
interface Place { pc: PcView; workspace: Workspace; pane: Pane }
const keyOfPane = ({ pc, pane }: Pick<Place, "pc" | "pane">): string => `${pc.address}|${pane.id}`;
/** What somebody may call it: by its own name, or by that of its tab. */
const namesOf = ({ pc, pane }: Pick<Place, "pc" | "pane">): string[] => [pane.title, tabOf(pc, pane)?.name ?? ""].map((name) => name.toLowerCase());
/** All there is, what the list has of `word`, and where somebody was before. */
function lookFor(word: string, made: Space[][], before: readonly number[]) {
  const pcs = made.map((spaces, at) => pcOf(at === 0 ? "" : `/pc/${at}`, spaces));
  const there: Place[] = pcs.flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace).map((pane) => ({ pc, workspace, pane }))));
  const last = [...new Set(before.map((at) => keyOfPane(there[at % there.length]!)))], found = foundIn(pcs, word, panesOf, last);
  return { there, last, found, spaces: pcs.flatMap((pc) => workspacesOf(pc).map((workspace) => ({ pc, workspace }))) };
}
/** A terminal in a worktree whose agent was looked at last. */
const BESIDE_AGENT: Space[][] = [[{ name: "shop", linked: false, front: 0, panes: [{ title: "결제 서버", agent: true }] }, { name: "api", linked: true, front: 0, panes: [{ title: "build", agent: true }, { title: "로그", agent: false }] }]];
/** Two terminals in a tab that has a name. */
const IN_ONE_TAB: Space[][] = [[{ name: "shop", linked: false, front: 0, panes: [{ title: "결제 서버", agent: true }, { title: "dev", agent: false, tab: "로그" }, { title: "a", agent: false, beside: true }] }]];

test("A press on the row of a workspace opens one of the panes for which that was found, the one somebody was in last of them (#5483)", () => {
  fc.assert(fc.property(pcs, typed, looked, (made, words, before) => {
    const { found, last, spaces } = lookFor(words.toLowerCase(), made, before);
    for (const { pc, workspace } of spaces) {
      const its = found.placesOf(pc, workspace).map(keyOfPane), was = last.find((one) => its.includes(one)), front = `${pc.address}|${workspace.front!}`;
      if (its.length > 0) expect(keyOfPane(found.opens(pc, workspace))).toBe(was ?? (its.includes(front) ? front : its[0]!));
    }
  }), { examples: [[BESIDE_AGENT, "로그", [1]]] });
});

test("Each pane that is found by its name or by that of its tab has one row, a terminal as well as an agent (#5483)", () => {
  fc.assert(fc.property(pcs, typed, (made, words) => {
    const word = words.toLowerCase(), { there, found } = lookFor(word, made, []), rows = found.everyone.map(keyOfPane);
    const isCalled = (place: Place): boolean => namesOf(place).some((name) => name.includes(word));
    expect(there.filter(isCalled).map(keyOfPane).filter((key) => rows.filter((row) => row === key).length !== 1)).toEqual([]);
    // what was found otherwise, as by the name of its workspace, has none where it is a terminal
    expect(found.everyone.filter((place) => !place.pane.agent && !isCalled(place))).toEqual([]);
  }), { examples: [[BESIDE_AGENT, "로그"], [IN_ONE_TAB, "로그"]] });
});

test("Enter opens a pane that was found, and where somebody wrote all of a name one of that name (#5483)", () => {
  fc.assert(fc.property(pcs, typed, looked, (made, words, before) => {
    const word = words.toLowerCase(), { there, found, spaces } = lookFor(word, made, before), all = spaces.flatMap(({ pc, workspace }) => found.placesOf(pc, workspace));
    const first = found.first();
    expect(first === undefined).toBe(all.length === 0);
    if (first) expect(all.map(keyOfPane)).toContain(keyOfPane(first));
    if (there.some((place) => namesOf(place).includes(word))) expect(namesOf(first!)).toContain(word);
  }), { examples: [[[[{ name: "shop", linked: false, front: 0, panes: [{ title: "로그인 고치기", agent: true }, { title: "로그", agent: false }] }]], "로그", []], [IN_ONE_TAB, "로그", []]] });
});

test("While nobody looks for anything the row of a workspace opens the pane one was in last, and only agents have rows of their own (#5483)", () => {
  fc.assert(fc.property(pcs, looked, (made, before) => {
    const { there, last, found, spaces } = lookFor("", made, before);
    expect(found.everyone.map(keyOfPane)).toEqual(there.filter(({ pane }) => pane.agent).map(keyOfPane));
    for (const { pc, workspace } of spaces) {
      const its = workspace.panes.map((id) => `${pc.address}|${id}`);
      expect(keyOfPane(found.opens(pc, workspace))).toBe(last.find((one) => its.includes(one)) ?? `${pc.address}|${workspace.front!}`);
    }
  }));
});

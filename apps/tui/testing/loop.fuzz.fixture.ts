import { expect } from "bun:test";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { type OvisLayout, OVIS_LAYOUT_DOC } from "../../../packages/hc/layout-doc.ts";
import { Framer } from "../input/framer.ts";
import { focused } from "../model/focus.ts";
import { demo } from "./fixtures/demo.ts";
import { place } from "./fixtures/fixture.ts";
import { Run, type RunOptions } from "./run.ts";
import { agentPair, clipsOf, endTurn, oneTab, received, seenLabels, settled, zoomedElsewhere } from "./loop.fixture.ts";

export interface FuzzScene {
  readonly options: () => RunOptions;
  readonly given?: (run: Run) => Promise<void>;
  readonly then?: string;
}

const ACTIONS = ["l", "h", "z", "x", "?", "q", "w", "r", "P", "c", "["];
const TEXT = ["a", "q", "/", "f", "1", "e\u0301", "\u0301", "\u{1F469}\u200D\u{1F4BB}", "한", "中", "\uFF21", "\r"];

export const DEMO: FuzzScene = { options: () => ({ fixture: demo }) };
export const ZOOMED: FuzzScene = { options: () => ({ core: oneTab(3, true) }) };
const historyText = Array.from({ length: 60 }, (_, n) => `https://example.org/${n}`).join("\r\n") + "\r";
export const HISTORY: FuzzScene = {
  options: () => ({ fixture: { build: (core: FakeHcCore) => void place(core, { space: "w", spaceName: "w", tab: "t", tabName: "t" }, historyText) } }),
};

export const FOCUS_IN = "\x1b[I";
export const FOCUS_OUT = "\x1b[O";
export const hostFocus = async (run: Run, reportStr: string) => {
  run.type(reportStr);
  await run.advance(20);
};
export const markUnread = async (run: Run, terminal: string) => {
  const other = new HcConnection(() => run.core.transport());
  await other.call("terminal.label", { terminal, labels: { "herdr.seen": "0" } });
  other.close();
  await run.advance(20);
};
export const agentsScene = (given: (run: Run) => Promise<void>): FuzzScene => ({ options: () => ({ core: agentPair() }), given });
export const UNREAD = agentsScene(async (run) => {
  await hostFocus(run, FOCUS_IN);
  await endTurn(run, "t2");
  await run.keys("ctrl+b,w");
});

const report = (code: number, col: number, row: number, press = true) => `\x1b[<${code};${col};${row}${press ? "M" : "m"}`;
const click = (code: number, col: number, row: number) => report(code, col, row) + report(code, col, row, false);
export const MOUSE = {
  right: click(2, 51, 6),
  first: click(0, 52, 7),
  second: click(0, 52, 8),
  hover: report(35, 53, 8),
  sidebar: click(0, 5, 4),
};
const pointer = (token: string) => token.startsWith("\x1b[<");
const MOUSE_REPORT_RE = new RegExp(String.raw`\x1b\[<[^Mm]*[Mm]`, "g");

export function gluedIn(tokens: readonly string[]): Set<number> {
  const glued = new Set<number>();
  let at = 0;
  for (const token of tokens) {
    if (!pointer(token)) {
      at += new TextEncoder().encode(token).length;
      continue;
    }
    for (const one of token.match(MOUSE_REPORT_RE)!) {
      for (let inner = 1; inner < one.length; inner++) glued.add(at + inner);
      at += one.length;
    }
  }
  return glued;
}

export function refusesInHold(picked: readonly string[], prefix: string): boolean {
  let resize = false;
  let wrote = false;
  let menu = false;
  let shown = false;
  return picked.some((token) => {
    if (shown) return true;
    shown = token === MOUSE.sidebar;
    if (wrote && ((token.startsWith(prefix) && token !== `${prefix}q`) || pointer(token))) return true;
    if (token === `${prefix}r`) resize = true;
    menu ||= token === MOUSE.right;
    wrote ||= token === `${prefix}z` || token === `${prefix}x` || token === "\r" || (resize && (token === `${prefix}h` || token === `${prefix}l`)) ||
      (menu && (token === MOUSE.first || token === MOUSE.second));
    return false;
  });
}

export async function fuzzOutcome(
  prefix: string,
  reads: Uint8Array[],
  scene = DEMO,
  settleBetween = scene === DEMO,
  glued: ReadonlySet<number> = new Set(),
) {
  const run = await Run.start(scene.options());
  try {
    await run.live();
    if (prefix !== "\x02") run.loop.dispatch({ type: "keys", keys: { prefix }, at: run.clock.current });
    await run.advance(1);
    await scene.given?.(run);
    let ended = false;
    void run.loop.done.then(() => { ended = true; });
    let offset = 0;
    for (const [at, read] of reads.entries()) {
      run.host.feed(read);
      offset += read.length;
      const inside = (reads[at + 1]?.[0] ?? 0) >> 6 === 0b10 || glued.has(offset);
      if (settleBetween || at === reads.length - 1) {
        if (inside) await run.advance(1);
        else await settled(run);
      }
    }
    if (scene.then !== undefined) {
      run.type(scene.then);
      await settled(run);
    }
    const model = run.loop.model();
    const layout = run.core.docs.get(OVIS_LAYOUT_DOC)?.value as OvisLayout | undefined;
    const made = new Map<string, string>();
    const named = <T>(value: T): T =>
      JSON.parse(
        JSON.stringify(value).replace(/ovis-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => {
          if (!made.has(id)) made.set(id, `made-${made.size}`);
          return made.get(id)!;
        }),
      );
    return named({
      ended,
      busy: model.notices.some((notice) => notice.code === "layout_busy"),
      focus: model.focus,
      shown: focused(model.world, model.focus).pane?.id ?? null,
      mode: model.mode.name,
      panes: model.world.workspaces.flatMap((workspace) => workspace.tabs.flatMap((tab) => tab.panes.map((pane) => pane.id))).sort(),
      zoomed: layout?.workspaces.flatMap((workspace) => workspace.tabs.map((tab) => tab.zoomed)) ?? [],
      clips: clipsOf(run),
      tops: Object.fromEntries(
        run.loop.panes.views().map((view) => {
          const shown = view.emulator?.history();
          return [view.terminal, shown?.ok ? shown.value.viewportTop : null];
        }),
      ),
      overlays: model.overlays.map((overlay) => ("field" in overlay ? `${overlay.kind}:${overlay.field.graphemes.join("|")}` : overlay.kind)),
      received: received(run),
      seen: await seenLabels(run),
    });
  } finally {
    await run.close();
  }
}

export type FuzzOutcome = Awaited<ReturnType<typeof fuzzOutcome>>;
export const compared = (seen: FuzzOutcome, framesBetween = false) =>
  seen.ended ? { ended: true, received: seen.received } : framesBetween ? { ...seen, seen: null } : seen;

export interface FuzzCase {
  readonly prefix: string;
  readonly scene: FuzzScene;
  readonly picked: string[];
}

/** Pre-generates all 125 random cases with the exact original PRNG seed (0x5eed) so sharding changes zero cases. */
export function generateFuzzCases(): FuzzCase[] {
  let seed = 0x5eed;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const variants: [prefix: string, scene: FuzzScene, count: number, tokens: string[]][] = [
    ["\x02", DEMO, 10, [...ACTIONS.map((action) => "\x02" + action), ...TEXT]],
    ["-", DEMO, 10, [...ACTIONS.map((action) => "-" + action), ...TEXT]],
    ["\x02", ZOOMED, 30, ["\x02w", "\x02l", "\x02h", "\x02z", "\x02x", "l", "h", "a", "Z", "\r"]],
    ["\x02", UNREAD, 15, ["l", "h", "l", "h", "\x02?", "q", "\r", "\x02w", "a"]],
    ["-", HISTORY, 30, ["-[", "q", "g", "k", "j", "f", "1", "v", "y", "/", "e", "\r", "Z"]],
    ["\x02", DEMO, 30, [MOUSE.right, MOUSE.first, MOUSE.second, MOUSE.hover, MOUSE.sidebar, "\x02\r", "\r", "a", "\x02w"]],
  ];
  const all: FuzzCase[] = [];
  for (const [prefix, scene, count, tokens] of variants) {
    for (let n = 0; n < count; n++) {
      const picked = Array.from({ length: 3 + Math.floor(random() * 4) }, () => tokens[Math.floor(random() * tokens.length)]!);
      all.push({ prefix, scene, picked });
    }
  }
  return all;
}

// A split inside an SGR mouse report advances the headless clock by at most one millisecond.
// Keep both reads' events and deadlines, including the shorter wait after ESC or ESC [.
function mouseSplit(reads: Uint8Array[], settleBetween: boolean) {
  const framer = new Framer(true);
  framer.setModes({ mouse: true, kitty: true });
  return reads.map((read, i) => {
    const events = framer.feed(read, settleBetween ? i : 0);
    return { events, deadline: framer.deadline(), discarding: framer.discarding() };
  });
}

export async function runFuzzCases(cases: readonly FuzzCase[]): Promise<void> {
  for (const { prefix, scene, picked } of cases) {
    const text = picked.join("");
    const settleBetween = (scene === DEMO || scene === HISTORY) && !refusesInHold(picked, prefix);
    const bytes = new TextEncoder().encode(text);
    const glued = gluedIn(picked);
    const whole = await fuzzOutcome(prefix, [bytes], scene, undefined, glued);
    if (settleBetween) expect({ text, busy: whole.busy }).toEqual({ text, busy: false });
    const joined = compared(whole, settleBetween);
    expect({ text, outcome: compared(await fuzzOutcome(prefix, [...bytes].map((byte) => Uint8Array.of(byte)), scene, settleBetween, glued), settleBetween) }).toEqual({ text, outcome: joined });
    let previous: ReturnType<typeof mouseSplit> | undefined;
    for (let cut = 1; cut < bytes.length; cut++) {
      const reads = [bytes.subarray(0, cut), bytes.subarray(cut)];
      // Frame every split. Replay the full loop once for adjacent cuts of the same report
      // that deliver identical input to the loop. The pinned cases below replay every cut.
      if (glued.has(cut)) {
        const split = mouseSplit(reads, settleBetween);
        if (glued.has(cut - 1) && Bun.deepEquals(split, previous, true)) continue;
        previous = split;
      }
      const outcome = compared(await fuzzOutcome(prefix, reads, scene, settleBetween, glued), settleBetween);
      expect({ text, cut, outcome }).toEqual({ text, cut, outcome: joined });
    }
  }
}

export async function runPinnedFuzzGates(): Promise<void> {
  for (const pinned of ["\x02wll\rZ", "\x02l\x02lZ", "\x02ll\x02lh", "\x02lab\x02hcd", "\x02l\x02xZ", "\x02l\x02zZ"]) {
    const gate = new TextEncoder().encode(pinned);
    const result = await fuzzOutcome("\x02", [gate], ZOOMED);
    expect({ pinned, busy: result.busy }).toEqual({ pinned, busy: true });
    const whole = compared(result);
    expect({ pinned, outcome: compared(await fuzzOutcome("\x02", [...gate].map((byte) => Uint8Array.of(byte)), ZOOMED)) }).toEqual({ pinned, outcome: whole });
    for (let cut = 1; cut < gate.length; cut++) expect({ pinned, cut, outcome: compared(await fuzzOutcome("\x02", [gate.slice(0, cut), gate.slice(cut)], ZOOMED)) }).toEqual({ pinned, cut, outcome: whole });
  }
  const rested = await fuzzOutcome("-", [], HISTORY, true);
  const atBottom = await fuzzOutcome("-", [new TextEncoder().encode("-[f1")], HISTORY, true);
  expect(atBottom.clips).toHaveLength(1);
  for (const pinned of ["-[gq-[f1", "-[gq-[f1Z", "-[gqZ"]) {
    const gate = new TextEncoder().encode(pinned);
    const seen = await fuzzOutcome("-", [gate], HISTORY, true);
    expect({ pinned, tops: seen.tops, clips: seen.clips }).toEqual({ pinned, tops: rested.tops, clips: pinned.includes("f1") ? atBottom.clips : [] });
    const whole = compared(seen, true);
    expect({ pinned, outcome: compared(await fuzzOutcome("-", [...gate].map((byte) => Uint8Array.of(byte)), HISTORY, true), true) }).toEqual({ pinned, outcome: whole });
    for (let cut = 1; cut < gate.length; cut++) expect({ pinned, cut, outcome: compared(await fuzzOutcome("-", [gate.slice(0, cut), gate.slice(cut)], HISTORY, true), true) }).toEqual({ pinned, cut, outcome: whole });
  }
  const told: [name: string, scene: FuzzScene, typed: string, leaves: Record<string, unknown>][] = [
    ["a pane passed over in navigate mode was never shown focused: its turn stays unread", UNREAD, "lh", { shown: "t1", mode: "navigate", seen: { t1: "0", t2: null } }],
    ["the help closed and opened again uncovered nothing: the turn that ended under it stays unread",
      agentsScene(async (run) => { await hostFocus(run, FOCUS_IN); await run.keys("ctrl+b,?"); await endTurn(run, "t1"); }),
      "\r\x02?", { overlays: ["help"], seen: { t1: "0", t2: null } }],
    ["a look neither ends nor begins again between two frames: a turn another client marked unread stays unread through a move away and back",
      agentsScene(async (run) => { await hostFocus(run, FOCUS_IN); await endTurn(run, "t1"); await markUnread(run, "t1"); await run.keys("ctrl+b,w"); }),
      "lh", { shown: "t1", seen: { t1: "0", t2: null } }],
    ["the host's focus coming back between the help's close and its reopening finds the help still on the screen",
      agentsScene(async (run) => { await hostFocus(run, FOCUS_IN); await run.keys("ctrl+b,?"); await hostFocus(run, FOCUS_OUT); await endTurn(run, "t1"); }),
      `\r${FOCUS_IN}\x02?`, { overlays: ["help"], seen: { t1: "0", t2: null } }],
    ["the host's focus coming back between a move and the move back finds the pane moved to not on the screen",
      agentsScene(async (run) => { await hostFocus(run, FOCUS_OUT); await endTurn(run, "t2"); await run.keys("ctrl+b,w"); }),
      `l${FOCUS_IN}h`, { shown: "t1", seen: { t1: "0", t2: null } }],
    ["a jump onto a pane another tab's zoom covers, then the last pane: back to the pane it left, the zoom where the jump put it",
      { options: () => ({ core: zoomedElsewhere() }), given: async (run) => { run.loop.dispatch({ type: "keys", keys: { last_pane: "prefix+y" }, at: run.clock.current }); await run.advance(1); }, then: "\x02y" },
      "\x02g/claude\r\r", { shown: "t1", focus: { previous: "t3" }, zoomed: [null, "t3"] }],
    ["copy mode entered on a pane and a copy made there, between two frames, show that pane to nobody and end no look: its turn stays unread, and so does the turn marked unread on the pane left and come back to",
      agentsScene(async (run) => { await hostFocus(run, FOCUS_IN); await endTurn(run, "t1"); await markUnread(run, "t1"); await endTurn(run, "t2"); }),
      "\x02l\x02[gvly\x02h", { shown: "t1", mode: "terminal", clips: ["pa"], seen: { t1: "0", t2: null } }],
  ];
  for (const [name, scene, typed, leaves] of told) {
    const bytes = new TextEncoder().encode(typed);
    const whole = await fuzzOutcome("\x02", [bytes], scene, false);
    expect({ name, outcome: whole }).toMatchObject({ name, outcome: leaves });
    expect({ name, outcome: await fuzzOutcome("\x02", [...bytes].map((byte) => Uint8Array.of(byte)), scene, false) }).toEqual({ name, outcome: whole });
    for (let cut = 1; cut < bytes.length; cut++) expect({ name, cut, outcome: await fuzzOutcome("\x02", [bytes.slice(0, cut), bytes.slice(cut)], scene, false) }).toEqual({ name, cut, outcome: whole });
  }
  const rename = [MOUSE.right, MOUSE.first];
  for (const tokens of [rename, [MOUSE.right, MOUSE.hover, "\r"], [...rename, "a"]]) {
    const gate = new TextEncoder().encode(tokens.join(""));
    const glued = gluedIn(tokens);
    const result = await fuzzOutcome("\x02", [gate], DEMO, true, glued);
    if (tokens === rename) expect(result.overlays.map((overlay) => overlay.split(":")[0])).toEqual(["text"]);
    const whole = compared(result, true);
    expect({ tokens, outcome: compared(await fuzzOutcome("\x02", [...gate].map((byte) => Uint8Array.of(byte)), DEMO, true, glued), true) }).toEqual({ tokens, outcome: whole });
    for (let cut = 1; cut < gate.length; cut++) expect({ tokens, cut, outcome: compared(await fuzzOutcome("\x02", [gate.slice(0, cut), gate.slice(cut)], DEMO, true, glued), true) }).toEqual({ tokens, cut, outcome: whole });
  }
}

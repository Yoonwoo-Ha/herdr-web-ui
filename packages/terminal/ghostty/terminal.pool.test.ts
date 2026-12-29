import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { GhosttyModule } from "../../ghostty-wasm/module.ts";
import { openPage, type Page } from "../../../apps/web/bridge/lib/page.fixture.ts";
import { GhosttyTerminal, TERMINAL_FAILED_EVENT, type TerminalFailure } from "./terminal.ts";
import { enginePoolStats } from "./vt.ts";

interface Inside {
  vt: { lease: { module: GhosttyModule }; engine: { x: Record<string, unknown> } } | null;
  restarts: { charged: number };
}
const inside = (term: GhosttyTerminal) => term as unknown as Inside;
const moduleOf = (term: GhosttyTerminal): GhosttyModule | null => inside(term).vt?.lease.module ?? null;

let page: Page;
let terms: GhosttyTerminal[] = [];
let hosts: HTMLElement[] = [];
const failures = new Map<HTMLElement, TerminalFailure[]>();
const hostOf = (term: GhosttyTerminal) => hosts[terms.indexOf(term)]!;

// the page's own classes as globals while a test runs, as useTerminalMount.hook.test.ts gives them a terminal
beforeEach(() => {
  page = openPage();
  const window = page.window;
  page.setGlobals({
    requestAnimationFrame: window.requestAnimationFrame.bind(window), cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    HTMLDivElement: window.HTMLDivElement, HTMLTextAreaElement: window.HTMLTextAreaElement,
    Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
    MouseEvent: window.MouseEvent, PointerEvent: window.PointerEvent, WheelEvent: window.WheelEvent, InputEvent: window.InputEvent,
    CompositionEvent: window.CompositionEvent, ResizeObserver: window.ResizeObserver,
  });
});
afterEach(async () => {
  for (const term of terms) term.dispose();
  terms = [];
  hosts = [];
  failures.clear();
  await page.close();
});

async function openTerminals(count: number, options: { scrollback?: number } = {}): Promise<void> {
  const started: Promise<void>[] = [];
  for (let i = 0; i < count; i++) {
    const host = document.createElement("div");
    page.container.append(host);
    failures.set(host, []);
    host.addEventListener(TERMINAL_FAILED_EVENT, (event) => failures.get(host)!.push((event as CustomEvent<TerminalFailure>).detail));
    const term = new GhosttyTerminal({ cols: 20, rows: 4, ...options });
    term.open(host);
    // a write is parsed only once the terminal's engine is in: its callback says the engine started
    started.push(new Promise((resolve) => term.write(`pane ${terms.length}\r\n`, resolve)));
    terms.push(term);
    hosts.push(host);
  }
  await Promise.all(started);
}

/** the next TERMINAL_FAILED_EVENT on `host` that `match` accepts, or a rejection after `ms` */
function nextFailure(host: HTMLElement, match: (detail: TerminalFailure) => boolean, ms = 10_000): Promise<TerminalFailure> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { host.removeEventListener(TERMINAL_FAILED_EVENT, listener); reject(new Error(`no matching ${TERMINAL_FAILED_EVENT} in ${ms} ms`)); }, ms);
    const listener = (event: Event): void => {
      const detail = (event as CustomEvent<TerminalFailure>).detail;
      if (!match(detail)) return;
      clearTimeout(timer);
      host.removeEventListener(TERMINAL_FAILED_EVENT, listener);
      resolve(detail);
    };
    host.addEventListener(TERMINAL_FAILED_EVENT, listener);
  });
}

/** the terminal's engine traps in libghostty's own write, reached through the terminal's public write */
function trapByWrite(term: GhosttyTerminal): void {
  const engine = inside(term).vt!.engine;
  engine.x = { ...engine.x, ghostty_terminal_vt_write: () => { throw new WebAssembly.RuntimeError("unreachable"); } };
  term.write("output that traps\r\n");
}

/**
 * the rows a drawn frame showed, read from the terminal's engine on its render event: happy-dom lays nothing out, so the
 * DOM rows cannot be read here (scripts/terminal-ghostty-demo-regression.ts checks the painted pane in a browser)
 */
const drawnText = (term: GhosttyTerminal): string => {
  const rows = term.buffer.active;
  return Array.from({ length: term.rows }, (_, y) => rows.getLine(rows.baseY + y)?.translateToString(true) ?? "").join("\n");
};

/** writes `text` and waits for a frame that put it on the page: the pane draws */
function drawsAgain(term: GhosttyTerminal, text: string, ms = 10_000): Promise<void> {
  const shown = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { subscription.dispose(); reject(new Error(`${text} was never drawn`)); }, ms);
    const subscription = term.onRender(() => {
      if (!drawnText(term).includes(text)) return;
      clearTimeout(timer);
      subscription.dispose();
      resolve();
    });
  });
  term.write(`${text}\r\n`);
  return shown;
}

/** on the terminal's next restart event writes `text` as the mount's attach replays the pane, and waits for it drawn */
function replaysOnRestart(term: GhosttyTerminal, text: string, ms = 10_000): Promise<void> {
  const host = hostOf(term);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${text} was never drawn after a restart`)), ms);
    const onFailed = (event: Event): void => {
      if (!(event as CustomEvent<TerminalFailure>).detail.restarting) return;
      host.removeEventListener(TERMINAL_FAILED_EVENT, onFailed);
      const subscription = term.onRender(() => {
        if (!drawnText(term).includes(text)) return;
        clearTimeout(timer);
        subscription.dispose();
        resolve();
      });
      term.write(`${text}\r\n`);
    };
    host.addEventListener(TERMINAL_FAILED_EVENT, onFailed);
  });
}

test("a trap restarts the terminals of its instance only, they draw again, and the trapped instance goes", async () => {
  await openTerminals(9);
  const culprit = terms[0]!;
  const shared = moduleOf(culprit)!;
  const group = terms.filter((term) => moduleOf(term) === shared);
  const other = terms.filter((term) => moduleOf(term) !== shared);
  expect(group).toHaveLength(8);
  expect(other).toHaveLength(1);
  const replayed = group.map((term, i) => replaysOnRestart(term, `replayed ${i}`));
  trapByWrite(culprit);
  await Promise.all(replayed);
  expect(hosts.map((host) => failures.get(host)!.length)).toEqual(terms.map((term) => (group.includes(term) ? 1 : 0)));
  await drawsAgain(other[0]!, "never stopped");
  expect(enginePoolStats().some((each) => each.lost)).toBe(false);
  const culpritModule = moduleOf(culprit);
  expect(terms.filter((term) => term !== culprit).some((term) => moduleOf(term) === culpritModule)).toBe(false);
  // a terminal opened after it never joins the culprit's instance, even where that instance would have room
  await openTerminals(1);
  expect(moduleOf(terms.at(-1)!)).not.toBe(culpritModule);
  for (const term of group.slice(1)) expect(inside(term).restarts.charged).toBe(0);
  expect(inside(culprit).restarts.charged).toBe(1);
});

test("a trap while a terminal is freed marks its instance lost: the others restart and no new terminal sits there", async () => {
  await openTerminals(3);
  const shared = moduleOf(terms[0]!)!;
  expect(terms.every((term) => moduleOf(term) === shared)).toBe(true);
  const restarted = terms.slice(1).map((term) => nextFailure(hostOf(term), (detail) => detail.restarting));
  const engine = inside(terms[0]!).vt!.engine;
  engine.x = { ...engine.x, ghostty_terminal_free: () => { throw new WebAssembly.RuntimeError("unreachable"); } };
  terms[0]!.dispose();
  expect(shared.trap).toBeInstanceOf(WebAssembly.RuntimeError);
  await Promise.all(restarted);
  await openTerminals(1);
  expect(terms.slice(1).some((term) => moduleOf(term) === shared)).toBe(false);
});

test("a terminal whose engine traps while it is made is the culprit: charged, and started again alone", async () => {
  await openTerminals(2);
  const shared = moduleOf(terms[0]!)!;
  const writable = shared as unknown as { exports: Record<string, unknown> };
  writable.exports = { ...writable.exports, ghostty_terminal_new: () => { throw new WebAssembly.RuntimeError("unreachable"); } };
  const neighbours = terms.map((term) => nextFailure(hostOf(term), (detail) => detail.restarting));
  const host = document.createElement("div");
  page.container.append(host);
  hosts.push(host);
  const made = nextFailure(host, (detail) => detail.restarting);
  const term = new GhosttyTerminal({ cols: 20, rows: 4 });
  terms.push(term);
  term.open(host);
  await Promise.all([made, ...neighbours]);
  expect(inside(term).restarts.charged).toBe(1);
  expect(terms.slice(0, 2).some((each) => moduleOf(each) === moduleOf(term))).toBe(false);
  await drawsAgain(term, "made at last");
});

test("a trap in a terminal's own mode read is that terminal's: it starts again alone and charged, its neighbour uncharged", async () => {
  await openTerminals(2);
  const [culprit, neighbour] = terms as [GhosttyTerminal, GhosttyTerminal];
  expect(moduleOf(culprit)).toBe(moduleOf(neighbour));
  const engine = inside(culprit).vt!.engine as unknown as { x: Record<string, (...args: number[]) => number>; e: { GhosttyTerminalData: { MODE: number } } };
  const get = engine.x["ghostty_terminal_get"]!;
  engine.x = { ...engine.x, ghostty_terminal_get: (terminal, key, out) => {
    if (key === engine.e.GhosttyTerminalData.MODE) throw new WebAssembly.RuntimeError("unreachable");
    return get(terminal, key, out);
  } };
  const restarted = [culprit, neighbour].map((term) => nextFailure(hostOf(term), (detail) => detail.restarting));
  // a write ends by asking whether a synchronized update holds the screen: that read traps
  culprit.write("output\r\n");
  await Promise.all(restarted);
  expect(inside(culprit).restarts.charged).toBe(1);
  expect(inside(neighbour).restarts.charged).toBe(0);
  expect(moduleOf(culprit)).not.toBe(moduleOf(neighbour));
  await drawsAgain(culprit, "culprit draws again");
});

test("a neighbour that meets the refusal before the loss is told stays a neighbour, uncharged", async () => {
  await openTerminals(2);
  const [culprit, neighbour] = terms as [GhosttyTerminal, GhosttyTerminal];
  const engine = inside(culprit).vt!.engine as unknown as { x: Record<string, (...args: number[]) => number> };
  engine.x = { ...engine.x, ghostty_terminal_get: () => { throw new WebAssembly.RuntimeError("unreachable"); } };
  const restarted = [culprit, neighbour].map((term) => nextFailure(hostOf(term), (detail) => detail.restarting));
  // the culprit's read traps and its error is caught; in the same turn, before the pool tells anyone, the neighbour reads
  // its own engine and meets the shared instance's refusal
  expect(() => (inside(culprit).vt as unknown as { syncOutput(): boolean }).syncOutput()).toThrow();
  neighbour.resizeSent();
  await Promise.all(restarted);
  expect(inside(culprit).restarts.charged).toBe(1);
  expect(inside(neighbour).restarts.charged).toBe(0);
  expect(moduleOf(culprit)).not.toBe(moduleOf(neighbour));
});

test("a trap in a read an input event makes is that terminal's: it starts again alone and charged, its neighbour uncharged", async () => {
  await openTerminals(2, { scrollback: 1_000_000 });
  const [culprit, neighbour] = terms as [GhosttyTerminal, GhosttyTerminal];
  expect(moduleOf(culprit)).toBe(moduleOf(neighbour));
  const engine = inside(culprit).vt!.engine as unknown as { x: Record<string, (...args: number[]) => number>; e: { GhosttyTerminalData: { ACTIVE_SCREEN: number } } };
  const get = engine.x["ghostty_terminal_get"]!;
  let read = 0;
  engine.x = { ...engine.x, ghostty_terminal_get: (terminal, key, out) => {
    if (key !== engine.e.GhosttyTerminalData.ACTIVE_SCREEN) return get(terminal, key, out);
    read++;
    throw new WebAssembly.RuntimeError("unreachable");
  } };
  const restarted = [culprit, neighbour].map((term) => nextFailure(hostOf(term), (detail) => detail.restarting));
  // a wheel over the pane asks the engine which screen it shows; whether that error leaves the listener is not the point
  const window = page.window as unknown as Window;
  const swallow = (event: Event): void => event.preventDefault();
  window.addEventListener("error", swallow);
  try {
    hostOf(culprit).dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true }));
  } catch { /* the trap left the listener */ } finally {
    window.removeEventListener("error", swallow);
  }
  await Promise.all(restarted);
  expect(read).toBe(1);
  expect(inside(culprit).restarts.charged).toBe(1);
  expect(inside(neighbour).restarts.charged).toBe(0);
  expect(moduleOf(culprit)).not.toBe(moduleOf(neighbour));
});

test("a culprit that traps again takes no other terminal down, and one that gives up gives its instance back", async () => {
  await openTerminals(9);
  const culprit = terms[0]!;
  const host = hostOf(culprit);
  const first = Promise.all(terms.filter((term) => moduleOf(term) === moduleOf(culprit)).map((term) => nextFailure(hostOf(term), (detail) => detail.restarting)));
  trapByWrite(culprit);
  await first;
  const counts = hosts.map((each) => failures.get(each)!.length);
  for (let attempt = 2; attempt <= 3; attempt++) {
    const again = nextFailure(host, (detail) => detail.restarting);
    trapByWrite(culprit);
    await again;
  }
  const aloneBefore = enginePoolStats().filter((each) => each.alone).length;
  const givenUp = nextFailure(host, (detail) => !detail.restarting);
  trapByWrite(culprit);
  await givenUp;
  expect(hosts.slice(1).map((each) => failures.get(each)!.length)).toEqual(counts.slice(1));
  expect(inside(culprit).vt).toBeNull();
  expect(enginePoolStats().filter((each) => each.alone)).toHaveLength(aloneBefore - 1);
  expect(enginePoolStats().some((each) => each.lost)).toBe(false);
});

test("a terminal that gave up names no text layer, as it draws none", async () => {
  await openTerminals(1);
  const culprit = terms[0]!;
  const host = hostOf(culprit);
  expect(host.getAttribute("data-renderer-kind")).toBe("dom");
  for (let attempt = 1; attempt <= 3; attempt++) {
    const again = nextFailure(host, (detail) => detail.restarting);
    trapByWrite(culprit);
    await again;
  }
  const givenUp = nextFailure(host, (detail) => !detail.restarting);
  trapByWrite(culprit);
  await givenUp;
  expect(host.hasAttribute("data-renderer-kind")).toBe(false);
});

test("a terminal disposed while it waits to start over leaves no timer behind", async () => {
  await openTerminals(1);
  const term = terms[0]!;
  jest.useFakeTimers();
  try {
    term.failForTest();
    expect(jest.getTimerCount()).toBe(1);
    term.dispose();
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.useRealTimers(); }
});

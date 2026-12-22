/**
 * Formal TLA-ts model of `PaneWaitList` (`apps/web/src/lib/paneWaitList.ts`).
 *
 * Imports and drives the production `PaneWaitList` class directly. The host around it follows `useTerminalMount.ts`,
 * and `type` follows the gate in `terminalTyping.ts` (`typeData`): text typed while the pane's draft is held goes to
 * that draft, a list of another pane ends first, and a key no list takes is sent at once.
 *
 * Verifies:
 * - `nothingWrongWasSeen`, judged at every send and hold:
 *   - a key reaches only the pane it was typed in, or its held draft, once, and only after every earlier key typed there;
 *   - no key runs ahead of the pane's held draft;
 *   - no key goes once its list waited past the limit;
 *   - a list that waits for a relay proof goes only at that attempt's proof, before its deadline, with the gate open;
 *   - a key of the pane on screen is always sent, held or still waiting (another pane's keys may be dropped).
 * - `holdsArePaired` and `hintOnlyWhileHolding`: each hold told is ended once, and the hint never outlives it.
 * - `timersBelongToTheList`: no timer is left once nothing waits.
 *
 * Bounds: 2 panes (`"p1"` first, one switch), 2 keys of printable text, 2 lists, 2 relay attempts, 1 gate change. Without
 * `--full` only the first list may wait for an attach, and two lists share 1 key.
 * Left out: chords and control keys, masked prompts, and the user's Send or Discard of a held draft.
 *
 * Traceability: `apps/web/src/lib/paneWaitList.ts`, `apps/web/src/lib/useTerminalMount.ts`
 */
import { PaneWaitList } from "../apps/web/src/lib/paneWaitList.ts";
import { FULL } from "./bounds.ts";

type Pane = "p1" | "p2";
interface Key { readonly n: number; readonly pane: Pane }

const LISTS_AND_KEYS = FULL ? 4 : 3;
const LIMIT_MS = 5_000;
const PROOF_MS = 1_000;

const keys: { readonly pane: Pane; waiting: boolean }[] = [];
const held: Record<Pane, boolean> = { p1: false, p2: false };
const timers: { readonly at: number; readonly run: () => void }[] = [];
let current: Pane = "p1";
let clock = 0;
/** whether the pane takes input now: either way at the start, then one change */
let gate: boolean;
let gateChanged = false;
let lists = 0;
let attempt = 0;
/** when the newest list started, and what it waits for: an attach, or the proof of one attempt before its deadline */
let startedAt = 0;
let awaited: { readonly attempt: number; readonly deadline: number } | null = null;
/** what the list hears now: an attach, or that one attempt was proven or given up. Only the first two may release keys */
let releasing: "attach" | "given-up" | 1 | 2 | null = null;
let openHolds = 0;
let hint = false;
let violation: string | null = null;

const overtakes = (key: Key): boolean => keys.some((other, at) => at < key.n - 1 && other.pane === key.pane && other.waiting);

/** The key goes to the held draft of `pane`. */
function hold(pane: string, key: Key): void {
  const record = keys[key.n - 1]!;
  if (key.pane !== pane) violation ??= `key ${String(key.n)} of ${key.pane} held for ${pane}`;
  if (overtakes(key)) violation ??= `key ${String(key.n)} held ahead of a waiting key`;
  if (!record.waiting) violation ??= `key ${String(key.n)} held after it was sent, held or dropped`;
  record.waiting = false;
  held[key.pane] = true;
}

function send(pane: string, key: Key): boolean {
  const record = keys[key.n - 1]!;
  if (key.pane !== pane || pane !== current) violation ??= `key ${String(key.n)} of ${key.pane} sent to ${pane}`;
  if (!record.waiting) violation ??= `key ${String(key.n)} sent after it was sent, held or dropped`;
  if (held[key.pane]) violation ??= `key ${String(key.n)} ran ahead of the held draft`;
  if (overtakes(key)) violation ??= `key ${String(key.n)} ran ahead of a waiting key`;
  if (releasing !== null) {
    if (releasing === "given-up") violation ??= `key ${String(key.n)} sent as its attempt was given up`;
    if (clock - startedAt > LIMIT_MS) violation ??= `key ${String(key.n)} sent after its list's limit`;
    if (awaited !== null && (releasing !== awaited.attempt || clock >= awaited.deadline || !gate)) violation ??= `key ${String(key.n)} sent without its proof`;
  }
  if (!gate) { hold(pane, key); return false; }
  record.waiting = false;
  return true;
}

const list = new PaneWaitList<Key>({
  current: () => current,
  secretNow: () => false,
  draftHeld: (pane) => held[pane as Pane],
  send,
  retain: (pane, key) => { hold(pane, key); },
  gateOpen: () => gate,
  now: () => clock,
  setTimer: (run, ms) => {
    const timer = { at: clock + ms, run };
    timers.push(timer);
    return () => {
      const at = timers.indexOf(timer);
      if (at >= 0) timers.splice(at, 1);
    };
  },
  onHoldStart: () => { openHolds += 1; },
  onHoldEnd: () => { openHolds -= 1; },
  onHoldHint: (visible) => { hint = visible; },
});

/** A waiting key belongs to the list that waits. Only a key of a pane that left the screen may go nowhere. */
function settle(): void {
  for (const key of keys) {
    if (!key.waiting || key.pane === list.pane) continue;
    if (key.pane === current) violation ??= "a key of the pane on screen vanished";
    key.waiting = false;
  }
  if (list.pane !== null) return;
  // nothing waits, so no time is measured from here: histories that differ only by the clock are one state
  clock = 0;
  startedAt = 0;
  awaited = null;
}

export const takeBack = (): void => {
  if (lists >= (FULL ? 2 : 1)) return;
  lists += 1;
  list.start(current);
  startedAt = clock;
  awaited = null;
  settle();
};

export const provisional = (): void => {
  if (lists >= 2 || lists + keys.length >= LISTS_AND_KEYS || held[current]) return;
  lists += 1;
  attempt += 1;
  const deadline = clock + PROOF_MS;
  list.carrier({ state: "provisional", attempt, deadline, now: () => clock });
  startedAt = clock;
  awaited = { attempt, deadline };
  settle();
};

export const type = (): void => {
  if (keys.length >= 2 || lists + keys.length >= LISTS_AND_KEYS) return;
  const key: Key = { n: keys.length + 1, pane: current };
  keys.push({ pane: current, waiting: true });
  if (held[current]) { hold(current, key); return; }
  if (list.pane !== null && list.pane !== current) list.take();
  if (!list.push(key, false)) send(current, key);
  settle();
};

export const attach = (): void => {
  if (list.pane === null) return;
  releasing = "attach";
  list.flush();
  releasing = null;
  settle();
};

export const proof = (of: 1 | 2, state: "proven" | "given-up"): void => {
  if (of > attempt || list.pane === null) return;
  releasing = state === "proven" ? of : "given-up";
  list.carrier({ state, attempt: of });
  releasing = null;
  settle();
};

export const changeGate = (): void => {
  if (gateChanged) return;
  gateChanged = true;
  gate = !gate;
};

export const switchPane = (): void => {
  current = "p2";
};

/** The next timer fires, or the page was throttled: the clock passes every limit and no timer has run yet. */
export const passTime = (throttled: boolean): void => {
  if (timers.length === 0) return;
  if (throttled) {
    if (clock - startedAt <= LIMIT_MS) clock = startedAt + LIMIT_MS + 1;
    return;
  }
  const next = timers.reduce((a, b) => (b.at < a.at ? b : a));
  if (next.at > clock) clock = next.at;
  timers.splice(timers.indexOf(next), 1);
  next.run();
  settle();
};

export const nothingWrongWasSeen = (): boolean => violation === null;
export const holdsArePaired = (): boolean => openHolds === (keys.some((key) => key.waiting) ? 1 : 0);
export const hintOnlyWhileHolding = (): boolean => !hint || openHolds === 1;
export const timersBelongToTheList = (): boolean => (list.pane === null ? timers.length === 0 : timers.length <= 2);

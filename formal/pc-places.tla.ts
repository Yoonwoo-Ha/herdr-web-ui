/**
 * Formal TLA-ts model of the windows of one device that share its places at a PC: a window opens, goes to the background,
 * is shown, is pressed or loses its network, and the PC lets the newest in.
 *
 * Drives the PC's `SignedInSessions` (`apps/host/relay/admissions.ts`) and each window's `PcPlace`
 * (`apps/web/bridge/lib/relay/pcPlace.ts`), with the few lines of `RelayTransport` around it (`failed`, `wake`, `reconnectNow`)
 * written out as actions.
 *
 * Verifies:
 * - `noMoreThanItsPlaces`: the device never has more sessions than places.
 * - `aRoundEnds`: after the last thing a person or the network did, the windows push each other out only so many times.
 * - `aLiveOneStaysWhileADeadOneIsThere`: no live session gives way while the PC holds a dead one of the same device.
 * - `theBackgroundPushesNobodyOut`: no window that was told its place is taken starts to come back while it is in the background.
 * - `whoIsLeftOutSaysSo`: at rest, a window on screen has its session or waits for a press, and says so.
 * - `onScreenComesFirst`: after a single event no window on screen is told to wait for a press while one in the background has a
 *   place. A second event within the round may lead to that, and a press puts it right.
 *
 * Bounds: 3 windows (one not open yet), 2 places, then 2 events (3 with `--full`), and the time a window waits before it may
 * come back by itself again passes once.
 * Assumed: that time is longer than a round (`COME_BACK_MS`), so it passes only while no window is on its way.
 * A window whose session the PC ended while it held it (`gone`) is not told that its place is taken: its resume is refused as after
 * a restart of the PC, so it comes back in the background too. `aRoundEnds` holds for the round that starts.
 * Left out: a PC full of other devices, the carriers an app races, and a window's resume that the PC refuses for another reason.
 *
 * Traceability: `apps/host/relay/admissions.ts`, `apps/web/bridge/lib/relay/pcPlace.ts`, `apps/web/bridge/lib/relay/transport.ts`
 */
import { FULL } from "./bounds.ts";
import { SignedInSessions } from "../apps/host/relay/admissions.ts";
import { COME_BACK_MS, PcPlace } from "../apps/web/bridge/lib/relay/pcPlace.ts";

type Which = 0 | 1 | 2;
interface Window {
  readonly place: PcPlace;
  hidden: boolean;
  /**
   * `held`: its network went and the PC keeps the session; `gone`: the PC ended it meanwhile; `told`: the PC said its place is
   * taken; `coming`: about to connect; `connecting`: its attempt is under way; `waits`: for its person
   */
  is: "closed" | "up" | "held" | "gone" | "told" | "coming" | "connecting" | "waits";
  /** the PC told it that its place is taken, and it has none since */
  placeless: boolean;
}

const PLACES = 2;
const EVENTS = FULL ? 3 : 2;
const ALL: readonly Which[] = [0, 1, 2];

const sessions = new SignedInSessions(8, PLACES);
const windows: readonly Window[] = ALL.map(() => ({ place: new PcPlace(), hidden: false, is: "closed", placeless: false }));
let now = 0;
let waited = false;
let events = 0;
/** events since the windows were last at rest and time passed */
let recent = 0;
let pushes = 0;
let wronged = false;
let pushedFromBackground = false;
let leftOut = false;

const has = (is: Window["is"]): boolean => windows.some((window) => window.is === is);
const atRest = (): boolean => !has("told") && !has("coming") && !has("connecting") && !has("gone") && !has("held");

function pushed(which: Which): void {
  const window = windows[which]!;
  if (window.is === "held") { window.is = "gone"; return; }
  if (has("held")) wronged = true;
  pushes += 1;
  window.is = "told";
}

function enter(which: Which): void {
  const window = windows[which]!;
  window.is = "up";
  window.placeless = false;
  window.place.up();
  sessions.admit("device", () => pushed(which), {
    route: "relay", since: 0, mux: { active: true, rttMs: undefined, measure: () => Promise.resolve(undefined) }, suspended: () => window.is === "held",
  });
}

enter(0);
enter(1);

function happens(): boolean {
  if (events === EVENTS) return false;
  events += 1;
  recent += 1;
  pushes = 0;
  return true;
}

export const opens = (which: Which): void => {
  if (windows[which]!.is !== "closed" || !happens()) return;
  enter(which);
};

export const hides = (which: Which): void => {
  const window = windows[which]!;
  if (window.is === "closed" || window.hidden || !happens()) return;
  window.hidden = true;
  if (window.is !== "connecting" && window.place.hid()) window.is = "waits";
};

export const isShown = (which: Which): void => {
  const window = windows[which]!;
  if (window.is === "closed" || !window.hidden || !happens()) return;
  window.hidden = false;
  if (window.place.waitsFor !== "shown") return;
  window.place.asked();
  window.is = "coming";
};

export const isPressed = (which: Which): void => {
  const window = windows[which]!;
  if (window.hidden || window.place.waitsFor === undefined || !happens()) return;
  window.place.asked();
  window.is = "coming";
};

export const losesItsNetwork = (which: Which): void => {
  const window = windows[which]!;
  if (window.is !== "up" || !happens()) return;
  window.is = "held";
};

/** The PC's word that the place is taken reaches the window. */
export const hears = (which: Which): void => {
  const window = windows[which]!;
  if (window.is !== "told") return;
  window.placeless = true;
  const back = window.place.lost(window.hidden, now);
  if (!back && !window.hidden && recent === 1 && windows.some((other) => other.is === "up" && other.hidden)) leftOut = true;
  window.is = back ? "coming" : "waits";
};

export const connects = (which: Which): void => {
  const window = windows[which]!;
  if (window.is !== "coming") return;
  if (window.hidden && window.placeless) pushedFromBackground = true;
  window.is = "connecting";
};

export const comes = (which: Which): void => {
  if (windows[which]!.is === "connecting") enter(which);
};

/** The attempt ends with no session, for the network's sake. */
export const failsToConnect = (which: Which): void => {
  const window = windows[which]!;
  if (window.is !== "connecting") return;
  window.is = window.hidden && window.place.hid() ? "waits" : "coming";
};

/** A resume finds the session, or its PC knows none and the window opens a new one. */
export const resumes = (which: Which): void => {
  const window = windows[which]!;
  if (window.is === "held") window.is = "up";
  else if (window.is === "gone") window.is = "coming";
};

export const timePasses = (): void => {
  if (waited || !atRest()) return;
  waited = true;
  now += COME_BACK_MS;
  recent = 0;
};

export const noMoreThanItsPlaces = (): boolean => sessions.size <= PLACES;
export const aRoundEnds = (): boolean => pushes <= PLACES + 2;
export const aLiveOneStaysWhileADeadOneIsThere = (): boolean => !wronged;
export const theBackgroundPushesNobodyOut = (): boolean => !pushedFromBackground;
export const whoIsLeftOutSaysSo = (): boolean =>
  !atRest() || windows.every((window) => window.is === "closed" || window.hidden || window.is === "up" || window.place.waitsFor === "press");
export const onScreenComesFirst = (): boolean => !leftOut;

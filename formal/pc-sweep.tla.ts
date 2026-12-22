/**
 * Formal TLA-ts model of the PC sweep (`pcSweepOn`, `apps/web/src/lib/relay/pcSweep.ts`).
 *
 * Imports and drives the production sweep directly, as a page's list does: automatic sweeps, a person's Check again, and
 * the front page's look for a PC to open. A seat, the browser's accounting, a PC's answer and a read of the pairings each
 * come by an action of their own, so a press, a sign-out, a PC that moves to another relay, a pairing that is forgotten
 * and a page that goes fall between any two of them.
 *
 * Verifies:
 * - `nothingWrongWasDone`, judged as each happens:
 *   - a press ends with the PC's answer while the PC is there: it never waits for a check that was dropped;
 *   - a check opens only to a PC that is there, by its key and relay of then;
 *   - no row says anything, and no answer is kept, of a PC that is not there.
 * - `aPressWaitsForNothingButASeat`: a pressed check that has not started asks for a seat as a press does, ahead of every
 *   automatic check: it waits for no other check, no accounting and no retry.
 * - `everyCheckEnds`: once nothing is under way nobody waits for a check, and no row says "checking"; and once the sweep
 *   is stopped no press waits.
 *
 * Bounds (`BOUNDS`): each variant crosses what can fall between one another. A press while another tab holds the
 * accounting or spent the browser's checks (`accounting`); presses on two PCs (`seats`); a sign-out and in (`account`); a
 * PC that moves (`moves`), also while the front page looks for it (`launches`); that look while another PC is pressed (`beside`); a pairing forgotten of a PC the account
 * lists (`forgets`); a press whose read of the pairing comes late (`reads`); a page that goes and comes back (`leaves`),
 * and one that is over (`stops`).
 * `inCheckSlot` and `budgetedProbe` stand for pcSweepBudget.ts by what each says it does: a seat goes to a press first,
 * and an automatic start is made, refused, or told to come back once the accounting is free. Left out: the timers (the
 * next minute's sweep, an answer that lapses), direct carriers, a list that is out of sight, a browser without locks, a
 * relay that turns a check away, and a read that began before a pairing was forgotten and ends after
 * (pcSweep.test.ts and pcSweepBudget.test.ts have the first five).
 *
 * Traceability: `apps/web/src/lib/relay/pcSweep.ts`
 */
import { pcSweepOn, type PcSweepPorts } from "../apps/web/src/lib/relay/pcSweep.ts";
import type { PcFinding, ProbeTarget } from "../apps/web/src/lib/relay/pcStatus.ts";
import type { RelayDevice } from "../packages/mux/relay-device.ts";

type Id = "x" | "y";
type Wide = "accounting" | "seats" | "account" | "moves" | "forgets" | "reads" | "launches" | "beside" | "leaves" | "stops";
type Spent = Record<"sweeps" | "presses" | "launches" | "busy" | "spentOut" | "signs" | "moves" | "forgets" | "hides" | "stops", number>;
const NONE: Spent = { sweeps: 1, presses: 1, launches: 0, busy: 0, spentOut: 0, signs: 0, moves: 0, forgets: 0, hides: 0, stops: 0 };
const BOUNDS: Record<Wide, Spent & { readonly pcs: readonly Id[]; readonly pressed: readonly Id[]; readonly first?: "sweep" | "press" | "launch" }> = {
  accounting: { ...NONE, first: "sweep", pcs: ["x"], pressed: ["x"], busy: 1, spentOut: 1 },
  seats: { ...NONE, pcs: ["x", "y"], pressed: ["x", "y"], sweeps: 0, presses: 2 },
  account: { ...NONE, first: "sweep", pcs: ["x"], pressed: ["x"], signs: 2 },
  moves: { ...NONE, pcs: ["x"], pressed: ["x"], moves: 1 },
  forgets: { ...NONE, first: "sweep", pcs: ["x"], pressed: ["x"], forgets: 1, busy: 1 },
  reads: { ...NONE, first: "press", pcs: ["x"], pressed: ["x"], spentOut: 1 },
  launches: { ...NONE, first: "press", pcs: ["x"], pressed: ["x"], sweeps: 0, launches: 1, moves: 1 },
  beside: { ...NONE, first: "launch", pcs: ["x", "y"], pressed: ["y"], sweeps: 0, launches: 1, busy: 1 },
  leaves: { ...NONE, first: "sweep", pcs: ["x"], pressed: ["x"], hides: 1 },
  stops: { ...NONE, first: "sweep", pcs: ["x"], pressed: ["x"], stops: 1 },
};

let wide: Wide | null = null;
const spent: Spent = { ...NONE, sweeps: 0, presses: 0 };
const spend = (what: keyof Spent): boolean => {
  if (wide === null || spent[what] >= BOUNDS[wide][what]) return false;
  spent[what] += 1;
  return true;
};

/** the browser's page: no timer fires by itself, and the page going is an action */
let pageHides: (() => void) | null = null;
Object.assign(globalThis, {
  setTimeout: () => 1, clearTimeout: () => {},
  addEventListener: (_event: string, hides: () => void) => { pageHides = hides; },
});
Object.defineProperty(globalThis, "navigator", { value: { locks: {} }, configurable: true });
Date.now = () => 0;

/** the account's directory, and the pairings of this device: a pairing names the relay the PC was on then */
let owner: "a" | null = "a";
let relay: "r1" | "r2" = "r1";
let saved = false;
let listed: readonly Id[] = [];
const target = (id: Id, at = relay): ProbeTarget => ({ server_id: id, server_public_key: `key of ${id}`, relay: at });
const directory = (): readonly ProbeTarget[] => listed.map((id) => target(id));
const pairings = (): RelayDevice[] => saved ? [{ ...target("x", "r1"), device_id: "1" } as RelayDevice] : [];
const routeOf = (device: ProbeTarget): string => `${device.server_id} ${device.relay}`;
/** Whether a check of the PC by this route has somebody it is for. */
const isThere = (device: ProbeTarget): boolean => [...pairings(), ...(owner === null ? [] : directory())].some((other) => routeOf(other) === routeOf(device));

interface Press { readonly id: Id; counts: boolean }
interface SeatAsk { readonly pressed: boolean; readonly take: () => void }
type Accounted = "starts" | "busy" | "spent out";
let presses: Press[] = [];
/** the sweeps and looks for a PC that go on */
let others = 0;
let over = false;
let seatsFree = 2;
let seatAsks: SeatAsk[] = [];
let accounting: { readonly id: string; readonly settle: (how: Accounted) => void }[] = [];
let retries: (() => void)[] = [];
let checks: { readonly id: string; readonly answer: (found: PcFinding) => void }[] = [];
let reads: (() => void)[] = [];
let shown: Record<string, string> = {};
let violation: string | null = null;

const read = <T>(what: () => T): Promise<T> => wide === "reads" ? new Promise((resolve) => { reads.push(() => resolve(what())); }) : Promise.resolve(what());

const ports: PcSweepPorts = {
  CHECK_AT_ONCE: 2, CHECK_PCS: 8, PC_RECHECK_MS: 60_000, OFFLINE_AFTER_MS: 900_000,
  probeInSight: (seen, hidden) => seen && !hidden,
  keyIdOf: (key) => key.replace("key of ", ""),
  targetRouteKey: routeOf,
  sweepOf: (devices) => [...devices],
  checkPc: () => Promise.reject(new Error("the model passes its own")),
  checkDirectPc: () => Promise.resolve(undefined),
  recentStarts: () => [], sweepCursor: () => 0,
  keepFinding: (id, _found, route) => { if (!isThere({ ...target(id as Id), ...route })) violation ??= "an answer was kept of a PC that is not there"; },
  keptAbsence: () => undefined, sessionAnsweredSince: () => false, onKeptPcFacts: () => () => {},
  displayFinding: ((_id: string, _route: unknown, own: unknown) => own) as PcSweepPorts["displayFinding"],
  inCheckSlot: (pressed, signal, run) => new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const ask: SeatAsk = { pressed, take: () => {
      seatsFree -= 1;
      void run(true).then(() => { seatsFree += 1; resolve(); });
    } };
    seatAsks.push(ask);
    signal.addEventListener("abort", () => {
      if (!seatAsks.includes(ask)) return;
      seatAsks = seatAsks.filter((other) => other !== ask);
      resolve();
    });
  }),
  budgetedProbe: async (start) => {
    if (start.signal.aborted || !start.live()) return undefined;
    const how = await new Promise<Accounted>((resolve) => { accounting.push({ id: start.id, settle: resolve }); });
    if (how === "busy") return { retry: new Promise<void>((resolve) => { retries.push(resolve); }) };
    if (how === "spent out" || start.signal.aborted || !start.live()) return undefined;
    const left = new Promise<undefined>((resolve) => { start.signal.addEventListener("abort", () => resolve(undefined)); });
    return Promise.race([start.relay((open) => open()), left]);
  },
};

const sweep = pcSweepOn(ports, {
  list: () => read(pairings), get: (id) => read(() => pairings().find((device) => device.server_id === id)),
} as Parameters<typeof pcSweepOn>[1], { active: () => true, redraw: () => { look(); } }, {
  extraTargets: directory, extraOwner: () => owner,
  probe: (device) => new Promise((resolve) => {
    if (!isThere(device)) violation ??= "a check opened to a PC that is not there";
    checks.push({ id: device.server_id, answer: resolve });
  }),
});

/** What the page shows: its rows as they are at each redraw. */
function look(): void {
  shown = Object.fromEntries([...sweep.status].map(([id, status]) => [id, status.kind]));
  for (const id of Object.keys(shown)) {
    if (![...pairings(), ...(owner === null ? [] : directory())].some((other) => other.server_id === id)) violation ??= "a row says something of a PC that is not there";
  }
}

/** A press of Check again on a PC, which ends with that PC's answer while it is there. */
function press(id: Id, list: boolean): void {
  const asked: Press = { id, counts: true };
  presses.push(asked);
  void sweep.checkOne(id, "front", list ? { devices: pairings() } : undefined).then((found) => {
    if (found === undefined && asked.counts) violation ??= "a press ended with no check";
    presses = presses.filter((other) => other !== asked);
  });
}
const nothingToCheck = (id?: Id): void => { for (const asked of presses) if (id === undefined || asked.id === id) asked.counts = false; };

const goesOn = (asked: Promise<unknown>): void => {
  others += 1;
  void asked.then(() => { others -= 1; });
};

export const sweeps = (): void => { if (!over && spend("sweeps")) goesOn(sweep.check()); };

/** `first`: the check that what follows falls into, asked for at once. */
export const begins = (more: Wide): void => {
  if (wide !== null) return;
  wide = more;
  listed = BOUNDS[more].pcs;
  if (more === "forgets") { saved = true; relay = "r2"; }
  const { first } = BOUNDS[more];
  if (first === "sweep") sweeps();
  if (first === "press") isPressed("x");
  if (first === "launch") launches();
};

export const isPressed = (id: Id): void => {
  if (wide === null || over || !BOUNDS[wide].pressed.includes(id) || !isThere(target(id)) || !spend("presses")) return;
  press(id, wide !== "reads");
};

/** The front page looks for a PC to open: its row's own key and relay, and where the PC moved to since. */
export const launches = (): void => {
  if (!spend("launches")) return;
  const row = target("x");
  goesOn(sweep.checkOne("x", "launch", row, { owner, stillListed: () => isThere(row), replacement: () => target("x") }));
};

/** A seat goes to a press before an automatic check, as pcSweepBudget.ts has it. */
export const takesASeat = (): void => {
  const ask = seatAsks.find(({ pressed }) => pressed) ?? seatAsks[0];
  if (ask === undefined || seatsFree === 0) return;
  seatAsks = seatAsks.filter((other) => other !== ask);
  ask.take();
};

export const isAccounted = (how: Accounted): void => {
  const [asked] = accounting;
  if (asked === undefined || (how === "busy" && !spend("busy")) || (how === "spent out" && !spend("spentOut"))) return;
  accounting = accounting.slice(1);
  asked.settle(how);
};

export const accountingIsFree = (): void => { const [retry] = retries; retries = retries.slice(1); retry?.(); };

export const answers = (id: Id): void => {
  const check = checks.find((other) => other.id === id);
  if (check === undefined) return;
  checks = checks.filter((other) => other !== check);
  check.answer({ kind: "answered", route: "relay", rttMs: 1 });
};

export const isRead = (first: boolean): void => {
  const done = first ? reads[0] : reads[1];
  if (done === undefined) return;
  reads = reads.filter((other) => other !== done);
  done();
};

export const signs = (): void => {
  if (!spend("signs")) return;
  owner = owner === null ? "a" : null;
  nothingToCheck();
  look();
};

/** The PC's directory row names another relay. */
export const moves = (): void => {
  if (!spend("moves")) return;
  relay = "r2";
  look();
};

/** The pairing is forgotten on this device; the account still lists the PC. */
export const forgets = (): void => {
  if (!saved || !spend("forgets")) return;
  saved = false;
  nothingToCheck("x");
  sweep.forget("x");
  look();
};

export const hides = (): void => {
  if (!spend("hides")) return;
  nothingToCheck();
  pageHides?.();
};

export const stops = (): void => {
  if (!spend("stops")) return;
  over = true;
  nothingToCheck();
  sweep.stop();
};

const isStill = (): boolean => seatAsks.length === 0 && accounting.length === 0 && retries.length === 0 && checks.length === 0 && reads.length === 0;

export const nothingWrongWasDone = (): boolean => violation === null;
export const everyCheckEnds = (): boolean => (!over || presses.length === 0)
  && (!isStill() || (presses.length === 0 && others === 0 && (over || !Object.values(shown).includes("checking"))));
export const aPressWaitsForNothingButASeat = (): boolean => presses.every(({ id, counts }) => !counts || reads.length > 0
  || checks.some((check) => check.id === id) || accounting.some((asked) => asked.id === id) || seatAsks.some(({ pressed }) => pressed));

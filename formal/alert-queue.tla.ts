/**
 * Formal TLA-ts model of `AlertQueue` (`apps/host/services/notify/alert-webhook-queue.ts`), the alerts that wait for the
 * chat webhook.
 *
 * Imports and drives the production class directly. The host around it follows `drain` in `alert-webhook.ts`: one post at
 * a time, alerts arrive at any moment, also while a post is out, and a post is taken, tried again or refused.
 *
 * Verifies:
 * - `nothingWrongWasSeen`, judged at every step:
 *   - an alert leaves only by being posted, by a newer one of its own terminal, by being over, by being given up after the
 *     last try or a refusal, or to make room, and the last two are told to the caller;
 *   - no alert is posted twice after the service took it, none that is over is posted, none after a newer one of its terminal;
 *   - a post goes out whenever something is news, with the least tried first, then a question before a finish, then the oldest;
 *   - what makes room is the oldest finish, or the oldest question when no finish waits.
 * - `everyAlertIsAccountedFor`: as many wait as were neither posted nor ended.
 *
 * Bounds: 3 terminals, 3 alerts (4 with `--full`), 2 tries, room for 2, 1 alert that is over (of the first two).
 * Left out: the clock and the backoff, a destination changed meanwhile (the queue is emptied), and the text's size, which is
 * a free choice between a post of one alert and a joined one.
 *
 * Traceability: `apps/host/services/notify/alert-webhook-queue.ts`, `apps/host/services/notify/alert-webhook.ts`
 */
import { AlertQueue, type QueuedAlert } from "../apps/host/services/notify/alert-webhook-queue.ts";
import { FULL } from "./bounds.ts";

type Terminal = "p1" | "p2" | "p3";
type Fate = "waits" | "out" | "ended";
interface Told extends QueuedAlert { readonly n: number }

const ALERTS = FULL ? 4 : 3;
const TRIES = 2;
const ROOM = 2;

const queue = new AlertQueue<Told>(TRIES, ROOM);
const alerts: { readonly key: Terminal; question: boolean; news: boolean; tries: number; fate: Fate }[] = [];
let posting = false;
let overs = 0;
let violation: string | null = null;

const record = (alert: Told): (typeof alerts)[number] => alerts[alert.n - 1]!;

/** What an alert was no longer matters once it ended: histories that differ only by that are one state. */
function end(alert: (typeof alerts)[number]): void {
  Object.assign(alert, { question: false, news: true, tries: 0, fate: "ended" });
}
const newerWaits = (n: number): boolean => alerts.some((other, at) => at > n - 1 && other.key === alerts[n - 1]!.key && other.fate === "waits");

/** The queue told that it dropped `alert` to make room. */
function droppedForRoom(alert: Told): void {
  const dropped = record(alert);
  if (dropped.fate !== "waits") violation ??= "an alert that did not wait was dropped";
  if (alerts.filter((one) => one.fate === "waits").length <= ROOM) violation ??= "an alert was dropped with room left";
  if (dropped.question && alerts.some((one) => one.fate === "waits" && !one.question)) violation ??= "a question was dropped before a finish";
  if (alerts.slice(0, alert.n - 1).some((one) => one.fate === "waits" && one.question === dropped.question)) violation ??= "a newer alert was dropped before an older";
  end(dropped);
}

export const arrive = (key: Terminal, question: boolean): void => {
  if (alerts.length >= ALERTS) return;
  // the terminals are alike: histories that differ only by their names are one
  if (key !== "p1" && !alerts.some((one) => one.key === (key === "p3" ? "p2" : "p1"))) return;
  for (const older of alerts) if (older.key === key && older.fate === "waits") end(older);
  alerts.push({ key, question, news: true, tries: 0, fate: "waits" });
  const dropped = queue.add({ key, question, n: alerts.length });
  if (dropped !== null) droppedForRoom(dropped);
};

export const isOver = (n: 1 | 2): void => {
  const alert = alerts[n - 1];
  if (overs > 0 || alert === undefined || alert.fate === "ended") return;
  overs += 1;
  alert.news = false;
};

export const post = (joined: boolean): void => {
  if (posting) return;
  const taken = queue.take((alert) => record(alert).news, () => joined);
  for (const alert of alerts) if (alert.fate === "waits" && !alert.news) end(alert);
  if (taken.length === 0) {
    if (alerts.some((alert) => alert.fate === "waits")) violation ??= "nothing was posted though news waits";
    return;
  }
  if (!joined && taken.length > 1) violation ??= "alerts that do not fit were joined";
  posting = true;
  for (const alert of taken) {
    const told = record(alert);
    if (told.fate !== "waits") violation ??= `alert ${String(alert.n)} was posted though it no longer waits`;
    if (newerWaits(alert.n)) violation ??= `alert ${String(alert.n)} was posted though a newer one of its terminal waits`;
    told.fate = "out";
  }
  for (const alert of taken) {
    for (const [at, left] of alerts.entries()) {
      if (left.fate !== "waits") continue;
      const told = record(alert);
      if (left.tries < told.tries) violation ??= "an alert tried less was left behind";
      if (left.tries === told.tries && left.question && !told.question) violation ??= "a question was left behind a finish";
      if (left.tries === told.tries && left.question === told.question && at < alert.n - 1) violation ??= "an older alert was left behind a newer";
    }
  }
};

export const answer = (result: "taken" | "again" | "refused"): void => {
  if (!posting) return;
  posting = false;
  if (result === "taken") {
    queue.sent();
    for (const alert of alerts) if (alert.fate === "out") end(alert);
    return;
  }
  const lost = queue.failed(result === "again");
  let givenUp = 0;
  alerts.forEach((alert, at) => {
    if (alert.fate !== "out") return;
    alert.tries += 1;
    if (newerWaits(at + 1)) { end(alert); return; }
    if (result === "again" && alert.tries < TRIES) { alert.fate = "waits"; return; }
    end(alert);
    givenUp += 1;
    if (!lost.some((one) => one.n === at + 1)) violation ??= `alert ${String(at + 1)} was given up and nobody told`;
  });
  for (const alert of lost.slice(givenUp)) droppedForRoom(alert);
};

export const nothingWrongWasSeen = (): boolean => violation === null;
export const everyAlertIsAccountedFor = (): boolean => queue.size === alerts.filter((alert) => alert.fate === "waits").length;

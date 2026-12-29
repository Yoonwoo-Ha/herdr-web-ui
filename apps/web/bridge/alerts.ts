import type { AlertPrefs } from "../../../packages/protocol/notify-policy.ts";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import type { Tried, Way } from "../client/way.ts";
import type { Entity } from "../../../packages/wire/v1.ts";
import { readAlertFilters, withAlertFilters } from "./lib/alertFilters.ts";
import { indexedAccountService } from "../../../packages/account/service.ts";
import { watchAccountDoorbell } from "./lib/account/doorbell.ts";
import { LANGUAGE_SETTINGS, resolveLanguage } from "./lib/i18n/language.ts";
import { alertIsOver, closeAlerts, refreshNotificationState } from "./lib/notifications.ts";
import { ensurePushSubscription, heldPushSubscription, pushSupported, registerPendingPush, removeOtherPushSubscriptions, removePushSubscription, testDevicePush } from "./lib/push.ts";
import { indexedDeviceStore, indexedPendingPush } from "./lib/relay/device.ts";
import { readPushHealth, refreshPushHealth, resetPushHealth } from "./lib/pushHealth.ts";
import { SETTINGS_STORAGE_KEY } from "./lib/settingsKey.ts";
import { nativeTransport, setTransport, type Transport } from "./lib/transport.ts";
import { fields, kept } from "./shown.ts";

const settings = (): Record<string, unknown> => fields(kept(SETTINGS_STORAGE_KEY));
/** The switch and the wishes as today's settings have them (apps/web/src/lib/settings.ts), those of the filters beside them. */
const areOn = (): boolean => settings()["alertsOn"] !== false;
export function wishes(): AlertPrefs {
  const { alertInput, alertDone, language } = settings();
  return withAlertFilters({ input: alertInput !== false, done: alertDone === "off" || alertDone === "always" ? alertDone : "long", language: resolveLanguage(LANGUAGE_SETTINGS.find((one) => one === language) ?? "system") }, readAlertFilters());
}

/** Whether this device's alerts are not as today's settings have them: the page of another PC may have ended them or turned them off since. */
export const isAmiss = async (): Promise<boolean> => pushSupported() && !await heldPushSubscription() === areOn();

/** As today's page at its start, `serverId` where the page's worker may have been given a new address for that PC meanwhile: where this device's alerts go may have changed, or the PC may have lost it. What is asked for, and whether, is today's settings'. */
export async function stayRegistered(serverId: string | null, pc: Transport): Promise<void> {
  setTransport(pc);
  // an app asks its phone first whether it may
  await refreshNotificationState();
  if (serverId !== null) await registerPendingPush(serverId, indexedPendingPush, wishes(), areOn());
  await settle();
}
/** Does what is wished for, and whether this device has an address now. Read anew after each wait: somebody may have turned them on or off meanwhile, or chosen other ones, in another tab too, and that stands. */
async function settle(): Promise<boolean> {
  for (;;) {
    const on = areOn(), asked = wishes(), made = on && await ensurePushSubscription(asked) !== null;
    // turned off on the page of another PC, which could not tell this one
    if (!on) await end();
    if (areOn() === on && (!on || JSON.stringify(wishes()) === JSON.stringify(asked))) return made;
  }
}
/** A PC that is long in answering keeps no address of another one. */
const end = async (): Promise<void> => { await Promise.all([removePushSubscription(), removeOtherPushSubscriptions(() => !areOn())]); };

/** For the switch of the new screens (apps/web/client/alerts.ts), as today's page does them. */
export async function turnOn(pc: Transport, anew = false): Promise<boolean> {
  setTransport(pc);
  // what was found before says nothing of it any more, and stays unknown until the PC is asked again
  resetPushHealth();
  if (anew) await removePushSubscription();
  return settle();
}
/** Without its PC a browser gives the address up all the same; an app keeps it until the PC knows, and the next look tells that. */
export async function turnOff(pc: Transport | null): Promise<void> {
  resetPushHealth();
  setTransport(pc ?? { ...nativeTransport, fetch: () => Promise.reject(new TypeError("This PC is not reached")) });
  await end().catch((error: unknown) => { console.warn("Ovis: the PC was not told that this device's alerts are off", error); });
}
export async function test(pc: Transport): Promise<Tried> {
  setTransport(pc);
  try {
    const is = await testDevicePush();
    return is === "sent" || is === "missing" ? is : "failed";
  } catch (error) {
    const known: Partial<Record<string, Tried>> = { subscription_not_found: "missing", subscription_gone: "gone", read_only: "watch" };
    return known[String((error as { code?: unknown } | null)?.code)] ?? "failed";
  }
}

/** What today's line tells of them, for the one of the new screens. */
export async function troubled(pc: Transport): ReturnType<NonNullable<Way["troubled"]>> {
  setTransport(pc);
  await refreshPushHealth(areOn());
  const { checked, health: { problem } } = readPushHealth();
  if (!checked) return undefined;
  // who said no to the phone knows that
  return problem === null || problem === "permission" ? null : problem === "rejected" ? "refused" : "unmade";
}

/** As every page of the shell in an app: this phone's doorbell of the account follows the sign-in, and one that somebody tapped opens the PC where a device waits. Every page has the card for a PC that waits. */
export function answerRings(open: (serverId: string) => void): void {
  watchAccountDoorbell({ service: indexedAccountService, devices: () => indexedDeviceStore.list(), here: () => null, open });
}

export type Shown = Parameters<NonNullable<Way["shows"]>>[0];
let known = "";
/** Its runtime has answered: until then the panes are those of before (apps/web/client/pc.ts). */
const isRead = (pc: Entity | undefined): boolean => pc?.kind !== "pc" || pc.version !== null;
/** By the id an alert has it under: herdr's own, which is another one after the pane went to another workspace. That one counts, as an id is given out again. */
function statusesOf(entities: ReadonlyMap<string, Entity>): Map<string, AgentStatus> {
  const panes = [...entities.values()].filter((entity) => entity.kind === "pane"), by = (idOf: (pane: (typeof panes)[number]) => string | undefined) =>
    panes.flatMap((pane): [string, AgentStatus][] => { const id = idOf(pane); return id === undefined ? [] : [[id, pane.failed && pane.status !== "working" ? "failed" : pane.status]]; });
  return new Map([...by(({ id }) => id), ...by(({ own }) => own)]);
}
/** Takes away what is over of this device's alerts, as `latest` shows the PCs: answered elsewhere, or its agent works again, or the pane is gone. A PC that is not reached says nothing of its own. `addressOf`: where a PC stands that an alert names. */
export async function tidyAlerts(addressOf: (machineId: string) => string, latest: () => Shown): Promise<void> {
  const panes = (): ReadonlyMap<string, ReadonlyMap<string, AgentStatus>> => new Map(latest().filter(({ connection, entities }) => connection === "live" && isRead(entities.get("pc"))).map(({ address, entities }) =>
    [address, statusesOf(entities)]));
  const now = JSON.stringify([...panes()].map(([address, all]) => [address, ...all]));
  if (now === known) return;
  known = now;
  await closeAlerts(({ machineId, paneId, kind }) => {
    // as it is by now, for the alerts were asked for first
    const all = panes().get(addressOf(machineId));
    return all !== undefined && alertIsOver(kind, all.get(paneId));
  });
}

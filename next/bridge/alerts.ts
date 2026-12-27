import type { AlertPrefs } from "../../packages/protocol/notify-policy.ts";
import type { AgentStatus } from "../../packages/protocol/protocol.ts";
import type { Way } from "../client/way.ts";
import type { Entity } from "../protocol/v1.ts";
import { readAlertFilters, withAlertFilters } from "../../apps/web/src/lib/alertFilters.ts";
import { indexedAccountService } from "../../packages/account/service.ts";
import { watchAccountDoorbell } from "../../apps/web/src/lib/account/doorbell.ts";
import { LANGUAGE_SETTINGS, resolveLanguage } from "../../apps/web/src/lib/i18n/language.ts";
import { alertIsOver, closeAlerts, refreshNotificationState } from "../../apps/web/src/lib/notifications.ts";
import { ensurePushSubscription, heldPushSubscription, pushSupported, registerPendingPush, removeOtherPushSubscriptions, removePushSubscription } from "../../apps/web/src/lib/push.ts";
import { indexedDeviceStore, indexedPendingPush } from "../../apps/web/src/lib/relay/device.ts";
import { readPushHealth, refreshPushHealth } from "../../apps/web/src/lib/pushHealth.ts";
import { SETTINGS_STORAGE_KEY } from "../../apps/web/src/lib/settingsKey.ts";
import { setTransport, type Transport } from "../../apps/web/src/lib/transport.ts";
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
  const on = areOn(), alerts = wishes();
  if (serverId !== null) await registerPendingPush(serverId, indexedPendingPush, alerts, on);
  if (on) { await ensurePushSubscription(alerts); return; }
  // turned off on the page of another PC, which could not tell this one
  await removePushSubscription();
  await removeOtherPushSubscriptions(() => !areOn());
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

/** As every page of the shell in an app: this phone's doorbell of the account follows the sign-in, and one that somebody tapped opens the PC where a device waits to be let in. Today's page has the card for that. */
export function answerRings(open: (serverId: string) => void): void {
  watchAccountDoorbell({ service: indexedAccountService, devices: () => indexedDeviceStore.list(), here: () => null, open });
}

export type Shown = Parameters<NonNullable<Way["shows"]>>[0];
let known = "";
/** Its runtime has answered: until then the panes are those of before (next/client/pc.ts). */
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

import type { SharedPreferenceKey, SharedPreferencesDoc } from "../../../packages/wire/preferences.ts";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { refused } from "./refused.ts";
import { all, change, notifySettings, pending, said, TOOK, UNSAID } from "./settings.ts";
import { fetch } from "./way.ts";
import { t } from "./words.ts";

const REQ_MS = 10_000, TRIES = 5;
type Kept = Readonly<Record<string, unknown>>;

/** This page goes by what the PC has now. */
function take(settings: Kept, keys: readonly SharedPreferenceKey[]): void {
  const news = Object.fromEntries(keys.flatMap((key) => key in settings && !pending.has(key) ? [[key, settings[key]]] : []));
  if (Object.keys(news).length === 0) return;
  change(news);
  if (said.byPc !== UNSAID) said.byPc = { ...said.byPc, ...news };
  notifySettings(); dispatchEvent(new Event(TOOK));
}

/**
 * Asks the PC, with what it answers. `ahead`: the keys of which it told something else than `from` meanwhile. It tells
 * every change in its order, also the one asked for here, so an answer that comes after that is the older of the two.
 */
async function ask<T>(url: string, keys: readonly SharedPreferenceKey[], from: Kept, init: RequestInit = {}): Promise<{ answer: Response; body: T; ahead: ReadonlySet<string> }> {
  const ahead = new Set<string>(), look = (): void => { for (const key of keys) if (key in said.byPc && JSON.stringify(said.byPc[key]) !== JSON.stringify(from[key])) ahead.add(key); };
  addEventListener(TOOK, look);
  try { const answer = await fetch(url, { ...init, signal: within(REQ_MS) }); return { answer, body: await answer.json() as T, ahead }; } finally { removeEventListener(TOOK, look); }
}

/**
 * Changes those of the settings that hold for all devices that are called `keys`, at the PC that keeps them, `own`: `to`
 * makes the new ones from those it has now, and anew where another device or today's Ovis was first, so that neither loses
 * what the other did. Nothing is changed where it says null, as it is so already, or false, as it cannot be. Answers why
 * it was not done, or null once it was.
 */
export async function editShared(own: PcView, keys: readonly SharedPreferenceKey[], to: (kept: Kept) => Partial<Record<SharedPreferenceKey, unknown>> | null | false): Promise<string | null> {
  const url = `${own.address}/api/preferences`;
  if (own.watch) return t.onlyWatches;
  try {
    const now = await ask<SharedPreferencesDoc>(url, keys, said.byPc);
    if (!now.answer.ok) return `${t.notDone} ${(await refused(now.body)).message}`;
    let doc = now.body, { ahead } = now;
    const taken = (settings: Kept): void => take(settings, keys.filter((key) => !ahead.has(key)));
    for (let left = TRIES; ; left--) {
      // what nobody changed yet for all of them is as this device has it
      const settings = to({ ...all, ...doc.settings });
      if (!settings) { taken(doc.settings); return settings === false ? t.notDone : null; }
      const { answer, body, ...put } = await ask<SharedPreferencesDoc & { current?: SharedPreferencesDoc }>(url, keys, doc.settings, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings, expected_revision: doc.revision }) });
      ({ ahead } = put);
      if (answer.ok) { taken(body.settings); return null; }
      if (answer.status !== 409 || !body.current || left <= 1) return `${t.notDone} ${(await refused(body)).message}`;
      doc = body.current;
    }
  } catch { return t.maybeDone; }
}

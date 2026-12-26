import type { SharedPreferenceKey, SharedPreferencesDoc } from "../protocol/preferences.ts";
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
 * Changes those of the settings that hold for all devices that are called `keys`, at the PC that keeps them, `own`: `to`
 * makes the new ones from those it has now, and anew where another device or today's Ovis was first, so that neither loses
 * what the other did. Nothing is changed where it says null, as it is so already, or false, as it cannot be. Answers why
 * it was not done, or null once it was.
 */
export async function editShared(own: PcView, keys: readonly SharedPreferenceKey[], to: (kept: Kept) => Partial<Record<SharedPreferenceKey, unknown>> | null | false): Promise<string | null> {
  const url = `${own.address}/api/preferences`;
  if (own.watch) return t.onlyWatches;
  try {
    let answer = await fetch(url, { signal: within(REQ_MS) });
    if (!answer.ok) return `${t.notDone} ${(await refused(await answer.json())).message}`;
    let doc = await answer.json() as SharedPreferencesDoc;
    for (let left = TRIES; ; left--) {
      // what nobody changed yet for all of them is as this device has it
      const settings = to({ ...all, ...doc.settings });
      if (!settings) { take(doc.settings, keys); return settings === false ? t.notDone : null; }
      answer = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, signal: within(REQ_MS), body: JSON.stringify({ settings, expected_revision: doc.revision }) });
      const body = await answer.json() as SharedPreferencesDoc & { current?: SharedPreferencesDoc };
      if (answer.ok) { take(body.settings, keys); return null; }
      if (answer.status !== 409 || !body.current || left <= 1) return `${t.notDone} ${(await refused(body)).message}`;
      doc = body.current;
    }
  } catch { return t.maybeDone; }
}

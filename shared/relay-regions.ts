export const GLOBAL_RELAY = "wss://relay.ovis.sh";

export const SEOUL_RELAY = "wss://relay-ap.ovis.sh";

export const REGIONAL_RELAYS: readonly string[] = [SEOUL_RELAY];

export function relayFallback(relay: string, regional: readonly string[] = REGIONAL_RELAYS): string | null {
  return regional.includes(relay) ? GLOBAL_RELAY : null;
}

export const GLOBAL_APP = "https://app.ovis.sh";
export const REGIONAL_APPS: Readonly<Record<string, string>> = { "wss://relay-ap.ovis.sh": "https://app-ap.ovis.sh" };

/**
 * Only a link with a pairing
 * code moves, since a phone keeps a PC's key in the origin it paired on and a saved PC has none in
 * the other; the native apps, which allow `app.ovis.sh` only, stay.
 */
export function regionalAppUrl(location: { origin: string; pathname: string; hash: string }, nativeApp: boolean): string | null {
  if (nativeApp || location.origin !== GLOBAL_APP || !location.hash.startsWith("#offer=") || !/^\/s\/[0-9a-f]{32}\/$/.test(location.pathname)) return null;
  try {
    const offer: unknown = JSON.parse(atob(location.hash.slice("#offer=".length).replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof offer !== "object" || offer === null) return null;
    const { relay, code } = offer as { relay?: unknown; code?: unknown };
    const app = typeof relay === "string" && typeof code === "string" ? REGIONAL_APPS[relay] : undefined;
    return app === undefined ? null : app + location.pathname + location.hash;
  } catch { return null; }
}

export async function regionalAppReady(app: string, fetcher: typeof fetch = fetch, timeoutMs = 3000): Promise<boolean> {
  const revision = async (origin: string): Promise<string | null> => {
    const response = await fetcher(`${origin}/build.json`, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    const body: unknown = response.ok ? await response.json() : null;
    const value = typeof body === "object" && body !== null ? (body as { revision?: unknown }).revision : undefined;
    return typeof value === "string" ? value : null;
  };
  try {
    const [here, there] = await Promise.all([revision(GLOBAL_APP), revision(app)]);
    return here !== null && here === there;
  } catch { return false; }
}

/**
 * The relay a phone saves for a PC that named `hints` in AUTH_OK (the preferred one first): only
 * one of Ovis's own relays, and only in place of one of Ovis's own, so a self-hosted relay is never
 * traded and a PC can only move its phones between Ovis's relays.
 */
export function hintedRelay(saved: string, hints: readonly string[] | undefined, regional: readonly string[] = REGIONAL_RELAYS): string {
  const ours = ovisRelay(regional);
  const preferred = hints?.[0];
  return preferred !== undefined && ours(saved) && ours(preferred) ? preferred : saved;
}

function ovisRelay(regional: readonly string[]): (relay: string) => boolean {
  return (relay) => relay === GLOBAL_RELAY || regional.includes(relay);
}

/**
 * The relays a phone keeps for a PC saved with `saved` from the ones it named in AUTH_OK: only Ovis's own, and only for a
 * PC saved with one of Ovis's, as `hintedRelay` moves it. Undefined when the PC named none of them.
 */
export function hintedRelays(saved: string, hints: readonly string[] | undefined, regional: readonly string[] = REGIONAL_RELAYS): readonly string[] | undefined {
  const ours = ovisRelay(regional);
  const kept = ours(saved) ? [...new Set(hints?.filter(ours))] : [];
  return kept.length > 0 ? kept : undefined;
}

/**
 * The relays a client may race to reach a PC, `relays[0]` first: none but `relays[0]` when it is not one of Ovis's (a
 * self-hosted relay is never traded). Once the PC named its relays (`hints`, as `hintedRelays` keeps them), those
 * only, the ones in `relays` first: a relay it no longer names would win a race it has nobody on. With none named,
 * every one of Ovis's in `relays` and the global relay a regional one falls back to.
 */
export function relayCandidates(relays: readonly string[], hints: readonly string[] | undefined, regional: readonly string[] = REGIONAL_RELAYS): string[] {
  const ours = ovisRelay(regional);
  const first = relays[0];
  if (first === undefined) return [];
  if (!ours(first)) return [first];
  const named = relays.filter(ours);
  const known = hints?.filter(ours) ?? [];
  if (known.length > 0) return [...new Set([...named.filter((relay) => known.includes(relay)), ...known])];
  return [...new Set([...named, ...named.map((relay) => relayFallback(relay, regional)).filter((relay): relay is string => relay !== null)])];
}

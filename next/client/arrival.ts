import { TODAY, VISIT } from "../protocol/first.ts";
import { arrival, isEarlier } from "./earlier-link.ts";
import { recall } from "./remember.ts";
import { FORMER, leadsIn, SERVED } from "./way.ts";

const FORMERLY = new RegExp(`^${FORMER}(?=/|$)`);
const kept = (key: string): string | null => { try { return sessionStorage.getItem(key); } catch { return null; } };
const known = {
  listed: (server: string): boolean => recall("ovis:next-pcs")?.includes(`"server_id":"${server}"`) === true,
  // by the workspace's id alone, behind which a link has the name too (next/protocol/old-link.ts)
  drafted: (machine: string, tab: string | null): boolean => {
    const drafts = `ovis:new-session-draft:\n${machine}\n`;
    if (tab === null) return kept(`${drafts}workspace`) !== null;
    try { return Object.keys(sessionStorage).some((key) => { const id = key.startsWith(drafts) && /^(?:tab|collie):([^]+)$/.exec(key.slice(drafts.length))?.[1]; return id && (tab === "" || tab === id || tab.startsWith(`${id}-`)); }); } catch { return false; }
  },
  inApp: "Capacitor" in globalThis,
};

/**
 * Where these screens show what stands at `href`: they stood at /next before, and links, bookmarks and alerts of the
 * earlier client name a PC and a pane in their query. null where only that client can show it. What lets a device in stays (key.ts).
 */
export function arrivalOf(href: string): string | null {
  const { pathname, search, hash } = new URL(href, location.href), path = pathname.replace(FORMERLY, "").replace(/^\/+/, "/") || "/";
  if (!/^\/(?:index\.html)?$/.test(path)) return path + search + hash;
  // whoever hands out this page for that has no other one
  if (!isEarlier(search) || new URLSearchParams(search).has(TODAY)) return `/${search}${hash}`;
  const to = arrival(search, known), code = new URLSearchParams(search).get("pair");
  return to === null ? null : `${to}${code === null ? "" : `${to.includes("?") ? "&" : "?"}pair=${encodeURIComponent(code)}`}${hash}`;
}

// a place in the history that somebody goes back to names others as they were called then
const stateNow = (): unknown => history.state && JSON.parse(JSON.stringify(history.state), (_, value: unknown) => typeof value === "string" ? value.replace(FORMERLY, "") : value);

/** This page is on its way to the earlier one: nothing is begun here, so that a code or a token in the address is used once, there. Nor in a tab that only takes a sign-in back (next/bridge/returned.ts). */
export let leaving = SERVED && location.pathname === "/callback";
if (SERVED) {
  // Back may lead to a place from before the update, which loads nothing. This is heard before the screens look where they are (go.ts)
  addEventListener("popstate", () => { if (FORMERLY.test(location.pathname)) history.replaceState(stateNow(), "", arrivalOf(location.href) ?? "/"); }, true);
  // the earlier page was opened from one of these screens for a moment, and loaded again there: that ends the visit
  const from = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload" && location.pathname === "/" ? kept(VISIT) : null;
  const to = from !== null && leadsIn(from) ? from : arrivalOf(location.href);
  if (to !== null) history.replaceState(stateNow(), "", to);
  else {
    leaving = true;
    const { search, hash } = location;
    location.replace(`/${search}&${TODAY}=1${hash}`);
  }
}

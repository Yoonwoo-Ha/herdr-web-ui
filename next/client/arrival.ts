import { TODAY, VISIT } from "../protocol/first.ts";
import { arrival, isEarlier } from "./earlier-link.ts";
import { recall } from "./remember.ts";
import { FORMER, leadsIn, SERVED } from "./way.ts";

const FORMERLY = new RegExp(`^${FORMER}(?=/|$)`);
const kept = (key: string): string | null => { try { return sessionStorage.getItem(key); } catch { return null; } };
const known = {
  listed: (server: string): boolean => recall("ovis:next-pcs")?.includes(`"server_id":"${server}"`) === true,
};

/**
 * Where these screens show what stands at `href`: they stood at /next before, and links, bookmarks and alerts of the
 * earlier client name a PC and a pane in their query. What lets a device in stays (key.ts).
 */
export function arrivalOf(href: string): string {
  const { pathname, search, hash } = new URL(href, location.href), path = pathname.replace(FORMERLY, "").replace(/^\/+/, "/") || "/";
  if (!/^\/(?:index\.html)?$/.test(path)) return path + search + hash;
  if (!isEarlier(search)) {
    // one that asked for the earlier page itself is like any other
    const said = new URLSearchParams(search), asks = said.has(TODAY);
    said.delete(TODAY);
    return `/${asks ? said.size > 0 ? `?${said.toString()}` : "" : search}${hash}`;
  }
  const to = arrival(search, known), code = new URLSearchParams(search).get("pair");
  return `${to}${code === null ? "" : `${to.includes("?") ? "&" : "?"}pair=${encodeURIComponent(code)}`}${hash}`;
}

// a place in the history that somebody goes back to names others as they were called then
const stateNow = (): unknown => history.state && JSON.parse(JSON.stringify(history.state), (_, value: unknown) => typeof value === "string" ? value.replace(FORMERLY, "") : value);

/** This tab only takes a sign-in back (next/bridge/returned.ts): nothing else is begun in it. */
export const leaving = SERVED && location.pathname === "/callback";
if (SERVED) {
  // Back may lead to a place from before the update, which loads nothing. This is heard before the screens look where they are (go.ts)
  addEventListener("popstate", () => {
    if (!FORMERLY.test(location.pathname)) return;
    history.replaceState(stateNow(), "", arrivalOf(location.href));
    // nor is a code or a token to stay in it: it is taken as one that is put behind the address of a page that stands (Inside, main.tsx)
    dispatchEvent(new Event("hashchange"));
  }, true);
  // the earlier page was opened from one of these screens for a moment, and loaded again there: that ends the visit
  const from = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload" && location.pathname === "/" ? kept(VISIT) : null;
  history.replaceState(stateNow(), "", from !== null && leadsIn(from) ? from : arrivalOf(location.href));
}

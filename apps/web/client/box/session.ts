import { arrival } from "../earlier-link.ts";
import { FORMER, HOME, isReached, leadsIn, pcIn, SERVED } from "../way.ts";
import { isLocalPage } from "./pages.ts";

type App = Pick<Location, "origin" | "port">;
/** What the address of a pane may say beside it. One that says more is to do more than show it, as to let a device in, and stays what it is. */
const SAYS = new Set(["machine", "ws", "pane", "view", "file", "sidebar"]);
/** The port Ovis has unless somebody chose another. */
const PORT = "7317";
/** As herdr and herdr-core name a pane: `w1:p2`, `t3`, `vps/t3`. */
const PANE = /^(?:[^:/\s]+:p\w+|(?:[^/\s]+\/)?t\d+)$/;

/** The screen of the pane that an address of Ovis names, as the PC which hands that out has it; null where it is none. */
function shownBy({ pathname, search, hash }: URL): { to: string; pane: string } | null {
  const asked = new URLSearchParams(search), path = pathname.replace(new RegExp(`^${FORMER}(?=/)`), "");
  if (hash || [...asked.keys()].some((name) => !SAYS.has(name))) return null;
  const pane = asked.get("pane");
  if (/^\/(?:index\.html)?$/.test(path)) return pane ? { to: arrival(search), pane } : null;
  const [, named] = /^(?:\/pc\/[^/]+)*\/pane\/([^/]+)(?:\/|$)/.exec(path) ?? [];
  if (!named || [...asked.keys()].some((name) => name !== "ws")) return null;
  try { return { to: path + search, pane: decodeURIComponent(named) }; } catch { return null; }
}

/**
 * Where these screens show the session that `href` leads to; null where it is any other page. `on` is the address of the
 * PC on which it was written: `localhost` is that one, and so is the PC that such a link names none or `local` for.
 * Another program there may have a page with a `pane` too: it must be on a port of Ovis, or name one as herdr does.
 */
export function sessionAt(href: string, on = "", app: App | undefined = globalThis.location as App | undefined): string | null {
  if (!URL.canParse(href)) return null;
  const url = new URL(href), local = isLocalPage(href);
  if (url.username || url.password || (!local && !(SERVED && app && url.origin === app.origin))) return null;
  const shown = shownBy(url);
  if (!shown || (local && !(url.port === PORT || (url.port !== "" && url.port === app?.port) || PANE.test(shown.pane)))) return null;
  const pc = pcIn(shown.to), rest = shown.to.slice(pc.length);
  // the PC that names others is the one this device reaches: what stands behind it has the same ones beside it
  const at = !local || (pc !== "" && isReached(pc)) ? pc : pc === "" || isReached(on) ? on + pc : on.replace(/\/pc\/[^/]+$/, "") + pc;
  const to = `${HOME}${at}${rest}`;
  return leadsIn(to) ? to : null;
}

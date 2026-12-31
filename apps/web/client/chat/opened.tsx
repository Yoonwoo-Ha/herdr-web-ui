/** That the pane's agent opened a page, or uses a browser, in one line, until somebody has opened that page here too or put the line away; and what it asks somebody to do in one, until that is done. */
import { AppWindow, Globe, Hand, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { addressOf } from "../box/files.ts";
import { BROWSER } from "../box/open.ts";
import { named } from "../own-named.ts";
import { isLocalPage } from "../box/pages.ts";
import { useBesideIt, useHanded } from "../handed.ts";
import { matching } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo, showsPages } from "../pcs.ts";
import { recall, remember } from "../remember.ts";
import { use } from "../used.ts";
import { SERVED, today } from "../way.ts";
import { t } from "../words.ts";
import { more } from "./more-words.ts";

/** The openings that are no news on this device, the last ones. */
const SEEN = "ovis:next-pages-seen", MOST = 100;
function seen(): readonly string[] {
  try { const kept: unknown = JSON.parse(recall(SEEN) ?? "[]"); return Array.isArray(kept) ? kept.filter((one) => typeof one === "string") : []; } catch { return []; }
}

/** Whether today's Ovis has room for a page beside a pane (apps/web/src/lib/panelWidth.ts). */
const useBeside = matching("(min-width: 980px)");

const Line = ({ sign, children }: { sign: ReactNode; children: ReactNode }) =>
  <div className="opened mx-auto w-full max-w-[calc(var(--chat-width)+1.5rem)] flex-none px-safe-3 pb-2"><p className="flex min-h-9 items-center gap-2 rounded-md border border-hair bg-panel pl-3 text-sm text-dim touch:min-h-11">{sign}{children}</p></div>;

/** What its agent asks somebody to do in the page that it handed over. */
export function Handed({ pc, pane }: { pc: PcView; pane: Pane }) {
  const handed = useHanded(pc, pane);
  return handed && <Line sign={<Hand size={14} className="flex-none text-blocked" aria-hidden />}>
    <span className="min-w-0 flex-1 py-1.5 [overflow-wrap:anywhere]" role="status"><span className="text-strong">“{handed.reason}”</span>{handed.waits ? ` ${t.afterThat}` : !handed.href && !pc.watch && ` ${t.atComputer}`}</span>
    {handed.href && !handed.waits && <a {...use("chat_show_page")} className="flex-none px-3 py-1.5 text-accent" href={handed.href}>{t.showIt}</a>}
  </Line>;
}

export function Opened({ pc, pane, page: { url, at, driven, chrome, browser } }: { pc: PcView; pane: string; page: NonNullable<Pane["page"]> }) {
  // what is older than one that was put away is no news either: a page that is driven was opened before
  const shown = showsPages(pc), of = `${pc.address}|${pane}|`, [past, setPast] = useState(() => seen().some((one) => one.startsWith(of) && Number(one.slice(of.length)) >= at)), beside = useBeside();
  const pass = (): void => { remember(SEEN, JSON.stringify([of + at, ...seen().filter((one) => !one.startsWith(of))].slice(0, MOST))); setPast(true); };
  const isThere = useBesideIt(pc, pane);
  if (past || (driven && isThere) || !/^https?:\/\//i.test(url)) return null;
  return <Line sign={chrome ? <AppWindow size={14} className="flex-none text-accent" aria-hidden /> : <Globe size={14} className="flex-none" aria-hidden />}>
    <span className={driven ? "min-w-0 shrink-[99] truncate" : "flex-none"}>{driven ? chrome ? named(browser, (keep) => more.usesOwn(keep(chrome))) : more.usesBrowser : more.openedPage}</span>
    {/* what it presses and types there is shown beside the pane, and not to who only watches; on a PC with an older Ovis by the earlier screens alone, which an app brings along. The line stays for whoever comes back while it does so */}
    {driven && !pc.watch && (shown || (beside && !SERVED)) ? <a {...use("chat_show_page")} className="mr-auto min-w-0 truncate py-1.5 text-accent touch:py-3" title={url} href={shown ? linkTo(pc, pane, BROWSER) : today(pc.address, driven, "chat")}>{shown ? t.showIt : more.showInOld}</a>
      // a site goes to the browser of this device: what the agent has of it is in one of its own
      : <a {...use("chat_show_page")} className="min-w-0 flex-1 truncate py-1.5 font-mono text-xs text-accent touch:py-3" title={url} onClick={driven ? undefined : pass} {...isLocalPage(url) ? { href: addressOf(pc, pane, url) } : { href: url, target: "_blank", rel: "noreferrer" }}>{url.replace(/^https?:\/\//i, "").replace(/\/$/, "")}</a>}
    <button type="button" className="grid size-9 flex-none place-items-center rounded-md hover:bg-hover hover:text-text touch:size-11" aria-label={more.putAway} title={more.putAway} onClick={pass}><X size={14} /></button>
  </Line>;
}

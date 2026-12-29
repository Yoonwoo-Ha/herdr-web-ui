import { TODAY } from "../../../packages/wire/first.ts";
import { meant } from "../../../packages/wire/old-link.ts";
import { drawn, go, isLeaving, isOver } from "./go.ts";
import { lastLooked, linkTo, ownOf, paneOf, pcOf, type Pcs, toldBy, workspacesOf } from "./pcs.ts";
import { HOME, screenAt, SERVED, today } from "./way.ts";

/** A second alert can name the very same pane and a different workspace. Only the last tap may redirect the page. */
let cancel: (() => void) | undefined;

/** Looks, once the PC's list is there, whether `opened`, the pane the page was opened at, is the one that its link meant, and goes to that one, in today's screens where these cannot show it. */
export function follow(all: Pcs, opened: string, ws: string | null): void {
  cancel?.();
  if (ws === null) return;
  const link = /^((?:\/pc\/[^/]+)?)\/(?:pane\/([^/]+)|$)/.exec(opened.slice(HOME.length));
  if (!link) return;
  const [, address = "", pane] = link;
  // The settings work even if this PC's runtime is stopped. Resolve the place beneath them independently.
  const asked = new URLSearchParams(location.search), page = asked.get("settings"), group = asked.get("at");
  if (page && /^[a-z-]+$/.test(page) && screenAt(location.href) === opened) {
    history.replaceState(history.state, "", opened);
    go(page === "menu" ? `${HOME}/settings` : `${HOME}/settings/${page}${group ? `?at=${encodeURIComponent(group)}` : ""}`);
  }
  const look = (): void => {
    // what lay over the screen goes first, and then it is opened
    if (screenAt(location.href) !== opened && isLeaving()) return addEventListener("popstate", look, { once: true });
    const pcs = all.views(), pc = pcs.find((one) => one.address === address);
    // an alert, say, of a PC with an older Ovis: only the earlier screens show its panes. An app has them; on the page of a PC it is said where that one opens (Older in away.tsx). Where it is the page's own, `leave` has more to do first
    if (pc?.connection === "update") {
      if (isOver() && drawn() === opened) return addEventListener("popstate", look, { once: true });
      end();
      if (!SERVED && pc !== ownOf(pcs) && screenAt(location.href) === opened) toEarlier(ws);
      return;
    }
    // one whose runtime has not answered yet still tells what was there before
    if (pc?.connection !== "live" || pcOf(pc)?.problem) return;
    end();
    if (drawn() !== opened) return;
    const id = pane ? decodeURIComponent(pane) : "", workspaces = workspacesOf(pc), other = meant(workspaces, id, ws);
    // it may only have gone to another workspace: it keeps the id it was told by first, and herdr's own of it is another one then
    const kept = paneOf(pc, id), moved = kept && (other === id || kept.own !== undefined) ? id : toldBy(pc, id);
    const target = moved ?? other;
    const lostWorkspace = !target || (!!ws && !kept && !moved && other === id && !meant(workspaces, "", ws));
    // The earlier client told of a closed workspace and returned to the last pane. Never guess at a replacement.
    const at = lostWorkspace && pane ? lastLooked(pcs, false, false) ?? `${HOME}/` : target && target !== id ? linkTo(pc, target) : opened;
    if (at !== opened) go(at, true, lostWorkspace);
    else if (!lostWorkspace && !isOver()) history.replaceState(history.state, "", opened);
    if (!lostWorkspace && (!pane || other === id || moved !== undefined)) return;
    // Never put a late hint on a pane somebody went on to while it was loading.
    void import("./with-old.ts").then(({ tellClosed }) => {
      const show = (): void => {
        if (isLeaving() || (isOver() && drawn() === at)) return addEventListener("popstate", show, { once: true });
        if (screenAt(location.href) === at) tellClosed(lostWorkspace);
      };
      show();
    }).catch((error: unknown) => { console.warn(error); });
  };
  // whoever has begun to write is where they want to be, also after a reload
  const stay = (event: Event): void => {
    // who writes there is not in yet
    if ((event.target as Element | null)?.closest?.("[data-door]")) return;
    if (isOver() || (!pane && event.type === "keydown")) return;
    end();
    if (screenAt(location.href) === opened) history.replaceState(history.state, "", opened);
  };
  const stop = all.subscribe(look), end = (): void => {
    cancel = undefined;
    stop();
    removeEventListener("popstate", look);
    for (const kind of ["input", "keydown"]) removeEventListener(kind, stay, true);
  };
  cancel = end;
  for (const kind of ["input", "keydown"]) addEventListener(kind, stay, true);
  look();
}

/** That PC has only the screens of before: to the same one of them. On a PC's own page nothing in the address asks for them after the next update. */
export function toEarlier(ws?: string): void {
  const [, pc = "", pane, face, file] = /^((?:\/pc\/[^/]+)?)\/(?:pane\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?|$)/.exec(screenAt(location.href).slice(HOME.length)) ?? [];
  const href = today(pc, pane && decodeURIComponent(pane), face === "terminal" ? face : "chat");
  // A shell keeps these names in the fragment. Only a PC's own page uses a query string.
  if (!SERVED) return location.replace(href);
  const to = new URL(href, location.href), asked = new URLSearchParams(location.search);
  to.searchParams.delete(TODAY);
  const workspace = ws ?? asked.get("ws"), page = asked.get("settings");
  if (workspace) to.searchParams.set("ws", workspace);
  if (page) to.searchParams.set("settings", page);
  if (face === "file" && file) to.searchParams.set("file", decodeURIComponent(file));
  location.replace(to.href);
}

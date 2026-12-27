import { meant } from "../protocol/old-link.ts";
import type { Drafts } from "./drafts.ts";
import { inWords } from "./earlier.ts";
import { go, isLeaving } from "./go.ts";
import { inTime, STORE_MS } from "./kept.ts";
import { isOpen, type Outbox, PASTED } from "./outbox.ts";
import { linkTo, ownOf, paneOf, pcOf, type Pcs, toldBy, workspacesOf } from "./pcs.ts";
import { soon } from "./soon.ts";
import { say } from "./spoken.tsx";
import { HOME, screenAt, today } from "./way.ts";
import { language } from "./words.ts";

const CLOSED = { en: "The terminal of this link is closed. This is another one of its workspace.", ko: "이 링크의 터미널은 닫혔어요. 같은 워크스페이스의 다른 터미널이에요." }[language];
/** So long it stays, or until somebody presses it. */
const CLOSED_MS = 8_000;
let endLast = (): void => {};
/** Whoever writes next should know that it is not the one they came for. It goes with the screen it is about. */
function tellClosed(): void {
  endLast();
  const line = document.createElement("button");
  line.type = "button";
  line.className = "note fixed inset-x-3 top-[calc(4rem+var(--top))] z-1 mx-auto w-fit max-w-85 rounded-2xl bg-bg px-4 py-2.5 text-left text-sm text-text";
  line.textContent = CLOSED;
  const at = screenAt(location.href), over = Date.now() + CLOSED_MS, root = document.getElementById("root") ?? document.body;
  let gone = false, watch: MutationObserver | undefined;
  const end = endLast = (): void => { gone = true; watch?.disconnect(); clearInterval(timer); line.remove(); };
  const timer = setInterval(() => { if (Date.now() > over || screenAt(location.href) !== at) end(); }, 250);
  line.addEventListener("click", end);
  // inside #root before Note so a note lies over this passive hint (both on main and with #8196's z-order); wait for React's first commit so createRoot does not clear it
  if (root === document.body || root.firstElementChild) root.prepend(line);
  else {
    watch = new MutationObserver(() => { if (!gone && root.firstElementChild) { watch?.disconnect(); root.prepend(line); } });
    watch.observe(root, { childList: true });
  }
  say(CLOSED);
}

/** Looks, once the PC's list is there, whether `opened`, the pane the page was opened at, is the one that its link meant, and goes to that one, in today's screens where these cannot show it. */
export function follow(all: Pcs, opened: string, ws: string): void {
  const [, address = "", pane] = /^((?:\/pc\/[^/]+)?)\/pane\/([^/]+)/.exec(opened.slice(HOME.length)) ?? [];
  if (pane === undefined) return;
  const look = (): void => {
    // what lay over the screen goes first, and then it is opened
    if (screenAt(location.href) !== opened && isLeaving()) return addEventListener("popstate", look, { once: true });
    const pcs = all.views(), pc = pcs.find((one) => one.address === address);
    // an alert, say, of a PC with an older Ovis: only today's screens show its panes. Where that is the page's own, `leave` has more to do first
    if (pc?.connection === "update") { end(); if (pc !== ownOf(pcs) && screenAt(location.href) === opened) toEarlier(); return; }
    // one whose runtime has not answered yet still tells what was there before
    if (pc?.connection !== "live" || pcOf(pc)?.problem) return;
    end();
    if (screenAt(location.href) !== opened) return;
    const id = decodeURIComponent(pane), other = meant(workspacesOf(pc), id, ws);
    // it may only have gone to another workspace: it keeps the id it was told by first, and herdr's own of it is another one then
    const kept = paneOf(pc, id), moved = kept && (other === id || kept.own !== undefined) ? id : toldBy(pc, id);
    if ((moved ?? other) === id) return history.replaceState(history.state, "", opened);
    go(linkTo(pc, moved ?? other), true);
    // the way there may be the one back, which takes a moment
    if (moved !== undefined) return;
    if (isLeaving()) addEventListener("popstate", tellClosed, { once: true }); else tellClosed();
  };
  // whoever has begun to write is where they want to be, also after a reload
  const stay = (): void => { end(); if (screenAt(location.href) === opened) history.replaceState(history.state, "", opened); };
  const stop = all.subscribe(look), end = (): void => { stop(); removeEventListener("popstate", look); for (const kind of ["input", "keydown"]) removeEventListener(kind, stay, true); };
  for (const kind of ["input", "keydown"]) addEventListener(kind, stay, true);
  look();
}

/** The PC has only today's screens now: to the same one of them. */
function toEarlier(): void {
  const [, pc = "", pane, face] = /^((?:\/pc\/[^/]+)?)\/pane\/([^/]+)(?:\/([^/]+))?/.exec(screenAt(location.href).slice(HOME.length)) ?? [];
  location.replace(pane === undefined ? today() : today(pc, decodeURIComponent(pane), face === "terminal" ? face : "chat"));
}
/** More than this its message box does not send. */
const MOST = 20_000;
/** Somebody went back to an Ovis of before. It does not know what still waits here: that stands in the message box of its pane there, and is never sent by itself. */
export async function leave(outbox: Outbox, drafts: Drafts): Promise<void> {
  drafts.leaves = true;
  // what the screens have still to write down as they go
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  const hand = async (): Promise<void> => {
    let over = false;
    const give = async (loose: boolean): Promise<true> => {
      for (const { request, address, pane, what } of outbox.items().filter(isOpen)) {
        if (outbox.isLoose(request) !== loose) continue;
        // that box cannot have files: they wait in the one of these screens, and their names say so there. A long paste is text again, where that box takes it
        const box = `${address}|${pane}`, files = what.kind === "message" ? what.files.map(({ file }) => file) : [], words = await inWords({ text: what.text ?? "", files });
        await outbox.take(request, () => {
          if (over) return false;
          const fits = drafts.of(box).text.length + words.length < MOST, text = fits ? words : [what.text, ...files.map(({ name }) => `[${name}]`)].filter(Boolean).join("\n\n");
          if (text) drafts.add(box, { text, files: fits ? files.filter(({ name }) => !PASTED.test(name)) : files });
          return true;
        });
      }
      return true;
    };
    // what only this page has would go with it
    await give(true);
    // what a silent store does not give back stays kept there, and goes once these screens are back. One that is known to be late already gets no more time
    await inTime(give(false));
    over = true;
    // the files, which are nowhere else now
    await soon(drafts.saved(), 2 * STORE_MS, "store");
  };
  // one window does it for all: two would write over each other in the box of one pane
  await ("locks" in navigator ? navigator.locks.request("ovis-leave", hand) : hand());
  toEarlier();
}

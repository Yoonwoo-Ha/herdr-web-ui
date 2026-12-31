import { Copy, ExternalLink, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import { type Asked, AskedMenu, RESTS_MS, SLOP, type Subject } from "./asked.tsx";
import { copyTold } from "./copy.ts";
import { ON_HOME } from "./home.ts";
import { words } from "./screens/menu-words.ts";

/** What a menu asked for over a link does: with that link, and with nothing around it. */
export const ofLink = (link: HTMLAnchorElement): Subject => ({ title: link.textContent.trim() || link.href, choices: [
  { icon: ExternalLink, label: words.openLink, uses: "link_open", act: () => link.click() }, { icon: Copy, label: words.copyLink, uses: "link_copy", act: () => void copyTold(link.href, "link") },
] });

/** The link in what was written that lies there. */
const linkAt = (target: EventTarget | null): HTMLAnchorElement | null => target instanceof Element ? target.closest<HTMLAnchorElement>(".says a[href]") : null;

/** An iPhone says nothing of a finger that rests: `rests` hears of one on a link. What it is lifted from is not pressed as well. */
function onRest(rests: (link: HTMLAnchorElement, at: Touch) => void, signal: AbortSignal): void {
  let timer: ReturnType<typeof setTimeout> | undefined, down: { at: Touch; link: HTMLAnchorElement } | undefined, rested = false;
  const over = (): void => {
    clearTimeout(timer);
    if (down) down.link.style.webkitUserSelect = "";
    down = undefined;
    rested = false;
  };
  const lift = (event: Event): void => { if (rested && event.cancelable) event.preventDefault(); over(); };
  document.addEventListener("touchstart", ({ target, touches }) => {
    over();
    const link = linkAt(target), at = touches[0]!;
    if (!link || touches.length > 1) return;
    down = { at, link };
    // only while the finger is on it: a mark that is drawn over a sentence has the words of its links too
    link.style.webkitUserSelect = "none";
    // a link that is written anew meanwhile stands in no page, and only itself hears of the finger's end
    for (const type of ["touchend", "touchcancel"]) target!.addEventListener(type, lift, { signal, once: true, passive: false });
    timer = setTimeout(() => { rested = true; if (link.isConnected) rests(link, at); }, RESTS_MS);
  }, { capture: true, passive: true, signal });
  document.addEventListener("touchmove", ({ touches: [now] }) => { if (down && now && Math.hypot(now.clientX - down.at.clientX, now.clientY - down.at.clientY) > SLOP) clearTimeout(timer); }, { capture: true, passive: true, signal });
  signal.addEventListener("abort", over);
}

/** What a finger that rests on a link in what was written has in an app that has no menu for that, also for a device that may only watch. */
export function LinkMenu() {
  const [asked, ask] = useState<Asked | null>(null);
  useEffect(() => {
    const stop = new AbortController(), early = { capture: true, signal: stop.signal };
    const asks = (link: HTMLAnchorElement, { clientX: x, clientY: y }: { clientX: number; clientY: number }): void => ask({ key: "link", on: link, x, y, by: "finger", open: true });
    if (ON_HOME) {
      document.documentElement.dataset["links"] = "";
      onRest(asks, stop.signal);
      return () => { delete document.documentElement.dataset["links"]; stop.abort(); };
    }
    let finger = false;
    document.addEventListener("pointerdown", ({ pointerType }) => { finger = pointerType !== "mouse"; }, early);
    document.addEventListener("contextmenu", (event) => {
      const link = linkAt(event.target);
      // it says the same as of a mouse at the end of a stroke over words, which are marked then
      if (!link || !finger || (event as PointerEvent).pointerType === "mouse") return;
      event.preventDefault();
      event.stopPropagation();
      asks(link, event);
    }, early);
    return () => stop.abort();
  }, []);
  if (!asked?.open) return null;
  const link = asked.on as HTMLAnchorElement, { title, choices } = ofLink(link);
  return <AskedMenu asked={asked} onClose={() => ask(null)} subject={{ title, choices: [
    // under a finger to copy it comes first, as a tap opens it already
    ...[...choices].reverse(),
    // it is refused where somebody closes what it opened: there is nothing to say of that
    ...typeof navigator.share === "function" ? [{ icon: Share2, label: words.shareLink, uses: "link_share" as const, act: () => void navigator.share({ url: link.href }).catch(() => {}) }] : [],
  ] }} />;
}

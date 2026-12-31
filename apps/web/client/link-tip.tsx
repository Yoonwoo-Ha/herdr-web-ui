import { Tooltip } from "@base-ui/react/tooltip";
import { useEffect, useId, useState } from "react";

/** So long a pointer rests on a link before it is told where that leads. */
const RESTS_MS = 300;
/** One whose words do not say it. Under a plan all of it is written already. */
const linkOf = (target: EventTarget | null): HTMLAnchorElement | null => { const link = target instanceof Element ? target.closest<HTMLAnchorElement>(".says a:is([data-to], .chip, .file)") : null; return link?.closest(".plan") ? null : link; };
/** Of a file the whole path is in the link too, without any room (written.css). */
const leads = (link: HTMLAnchorElement): string => (link.dataset["to"] ?? (link.title || link.textContent)).replace(/^mailto:/i, ""), seen = (link: HTMLAnchorElement): string => (link.querySelector(".name") ?? link).textContent.trim();

interface Told { link: HTMLAnchorElement; to: string; by: "mouse" | "keys" }
/** What is told of it now; null where it is gone, or says by now what it leads to. */
const toldOf = (link: HTMLAnchorElement, by: Told["by"]): Told | null => { const to = leads(link); return link.isConnected && (link.matches(".chip") || to !== seen(link)) ? { link, to, by } : null; };

/** Where a link in what was written leads, over it, while a mouse rests there or the keyboard is at it. One for all of them: a chat may have thousands. */
export function LinkTip() {
  const [told, tell] = useState<Told | null>(null), id = useId();
  useEffect(() => {
    const over = new AbortController(), early = { capture: true, signal: over.signal };
    // not `:focus-visible`, which Safari knows only from 15.4 on
    let under: HTMLAnchorElement | null = null, rests: ReturnType<typeof setTimeout> | undefined, keyed = false;
    const end = (): void => { clearTimeout(rests); under = null; tell(null); };
    document.addEventListener("pointerover", ({ target, pointerType }) => {
      // a file says it by itself under a mouse
      const over = pointerType === "mouse" ? linkOf(target) : null, link = over?.matches(".file") ? null : over;
      if (link === under) return;
      clearTimeout(rests);
      under = link;
      tell((now) => now?.by === "keys" ? now : null);
      if (link) rests = setTimeout(() => tell(toldOf(link, "mouse")), RESTS_MS);
    }, early);
    document.addEventListener("focusin", ({ target }) => { const link = linkOf(target); if (link && keyed) tell(toldOf(link, "keys")); }, early);
    document.addEventListener("keydown", ({ key }) => { keyed = true; if (key === "Escape") clearTimeout(rests); }, early);
    document.addEventListener("pointerdown", () => { keyed = false; }, early);
    for (const type of ["focusout", "pointerdown"]) document.addEventListener(type, end, early);
    document.documentElement.addEventListener("pointerleave", end, { signal: over.signal });
    // the keyboard brings a link into sight, and it goes along; from under a mouse it goes away
    document.addEventListener("scroll", () => { clearTimeout(rests); under = null; tell((now) => now?.by === "keys" ? now : null); }, { ...early, passive: true });
    return () => { over.abort(); clearTimeout(rests); };
  }, []);
  useEffect(() => {
    if (!told) return;
    const { link, by } = told, over = new AbortController();
    link.setAttribute("aria-describedby", id);
    // an answer that is still written may take it away, or have it lead elsewhere
    const changes = new MutationObserver(() => { const now = toldOf(link, by); if (now?.to !== told.to) tell(now); });
    changes.observe(document.body, { childList: true, characterData: true, attributes: true, attributeFilter: ["data-to"], subtree: true });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      // it closes this and stops no agent; in a terminal, and in a field of one line as for a name, it is that one's as well
      tell(null);
      if ((event.target as Element).closest(".terminal, input")) return;
      event.preventDefault();
      event.stopPropagation();
    }, { capture: true, signal: over.signal });
    return () => { over.abort(); changes.disconnect(); link.removeAttribute("aria-describedby"); };
  }, [told, id]);
  return told && <Tooltip.Root open><Tooltip.Portal><Tooltip.Positioner anchor={told.link} side="top" sideOffset={6} collisionPadding={8} className="pointer-events-none z-50 data-[anchor-hidden]:invisible">
    <Tooltip.Popup id={id} role="tooltip" className="line-clamp-6 max-w-[min(26rem,calc(100vw-1rem))] rounded-sm border border-line-strong bg-raised px-2.5 py-1.5 text-xs text-text wrap-anywhere shadow-menu">{told.to}</Tooltip.Popup>
  </Tooltip.Positioner></Tooltip.Portal></Tooltip.Root>;
}

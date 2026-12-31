import { Popover } from "@base-ui/react/popover";
import { PreviewCard } from "@base-ui/react/preview-card";
import { ChevronRight, ExternalLink } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { handy, useBack } from "./back.ts";
import { ICONS, type Pulls, reposOf, TINTS, usePress } from "./pull.tsx";
import { useWhose } from "./used.ts";
import { t } from "./words.ts";

/** A pointer rests as long on the mark as in today's Ovis before they show, and may be away as long. */
const RESTS = { delay: 160, closeDelay: 180 };
/** Eight of them, and the others are scrolled to. */
const LOOK = "scrolls max-h-[min(var(--available-height),26rem)] w-80 max-w-[calc(100vw-1rem)] rounded-lg border border-hair-strong bg-pop py-2 pl-2 shadow-menu outline-none";

/** Each with its title and how it stands, and as a link to GitHub, which a press opens here where it can. */
function Entries({ pulls, of, onOpen }: { pulls: Pulls; of: string | undefined; onOpen: () => void }) {
  const repo = reposOf(pulls), press = usePress(of, onOpen), Leads = of === undefined ? ExternalLink : ChevronRight;
  return <ul className="flex flex-col gap-1 text-xs/4">{pulls.map(({ number, url, title, state }) => {
    const Icon = ICONS[state];
    return <li key={url}><a href={url} target="_blank" rel="noreferrer" onClick={press(url)} className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
      <Icon size={14} aria-hidden className={`mt-px flex-none ${TINTS[state]}`} />
      <span className="min-w-0 flex-1"><span className="line-clamp-2 font-medium text-strong"><span className="font-mono text-dim tabular-nums">#{number}</span> {title}</span><span className="mt-0.5 block truncate text-dim">{[repo(url), t.pullState[state]].filter(Boolean).join(" · ")}</span></span>
      <Leads size={12} aria-hidden className="mt-0.5 flex-none text-faint" />
    </a></li>;
  })}</ul>;
}

/**
 * What a mark shows while a pointer rests on it, or the keyboard is at the link that it is: Base UI's preview of a link. A
 * press is the mark's own, and what it opens is not covered. `listed` is for a button that lists them itself, and says whether it does.
 */
export function PullCard({ pulls, of, side, mark, listed }: { pulls: Pulls; of: string | undefined; side: "right" | "top"; mark: ReactElement; listed?: boolean }) {
  const [open, setOpen] = useState(false), card = useRef<PreviewCard.Root.Actions>(null), close = (): void => card.current?.close(), whose = useWhose();
  const shown = open && !listed;
  // the preview leaves in the same render the list opens, so both are never in the page at once
  useEffect(() => { if (listed) { setOpen(false); card.current?.unmount(); } }, [listed]);
  // Escape closes this and stops no agent, and in a terminal it is the program's. In a field of one line, as for a name, it is that one's as well
  useEffect(() => {
    if (!shown) return;
    const heard = new AbortController();
    document.addEventListener("keydown", (event) => {
      const at = event.target as Element;
      if (event.key !== "Escape" || at.closest(".terminal")) return;
      close();
      if (at.matches("input")) return;
      event.preventDefault();
      event.stopPropagation();
    }, { signal: heard.signal, capture: true });
    return () => heard.abort();
  }, [shown]);
  // a button has a key of its own that lists them, and its list stands where the card does
  return <PreviewCard.Root actionsRef={card} open={shown} onOpenChange={(opens, { reason }) => setOpen(opens && (listed === undefined || !listed && reason === "trigger-hover"))}>
    <PreviewCard.Trigger {...RESTS} render={mark} {...listed === undefined ? { onPointerDown: close } : { onClick: close }} />
    {!listed && <PreviewCard.Portal {...whose}><PreviewCard.Positioner side={side} align="start" sideOffset={8}>
      <PreviewCard.Popup className={LOOK}><Entries {...{ pulls, of }} onOpen={close} /></PreviewCard.Popup>
    </PreviewCard.Positioner></PreviewCard.Portal>}
  </PreviewCard.Root>;
}

/** The mark of several where it is a button of its own: a press or a key lists them, where the card is while a pointer rests there, and they stay until they are closed. */
export function PullList({ pulls, of, label, look, tapped, children }: { pulls: Pulls; of: string | undefined; label: string; look: string; tapped: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(tapped), whose = useWhose();
  useBack(() => setOpen(false), open && handy());
  // it has all presses beside it, also those in a web page there, of which nobody here is told
  return <Popover.Root modal open={open} onOpenChange={setOpen}>
    <PullCard {...{ pulls, of }} side="top" listed={open} mark={<Popover.Trigger className={look} aria-label={label}>{children}</Popover.Trigger>} />
    <Popover.Portal {...whose}><Popover.Positioner side="top" align="start" sideOffset={8}>
      <Popover.Popup aria-label={label} className={LOOK}><Entries {...{ pulls, of }} onOpen={() => setOpen(false)} /></Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}

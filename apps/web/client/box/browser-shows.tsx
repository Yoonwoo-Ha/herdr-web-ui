import { type RefObject, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Mark, matching } from "../parts.tsx";
import { settings, settingsVersion, subscribeSettings } from "../settings.ts";
import { Hand, type Manner } from "./browser-hand.ts";
import type { BrowserLine } from "./browser-line.ts";
import type { Near } from "./browser-near.ts";
import { t } from "./browser-words.ts";

const stillness = matching("(prefers-reduced-motion: reduce)");
export function useManner(): Manner {
  useSyncExternalStore(subscribeSettings, settingsVersion);
  const less = stillness(), { agentMoves } = settings;
  return agentMoves === "off" ? "off" : less || agentMoves === "quiet" ? "calm" : "full";
}

const OVER = "pointer-events-none absolute top-0 left-0", SIGN = "drop-shadow-[0_2px_3px_#0007]";
/** What the agent does, drawn over the picture of its page: its pointer, what it says of that, and the marks of a press. Whoever does not see it hears the row over the page. */
export function AgentHand({ line, picture, near, agent, has, asks, ends }: { near?: Near | undefined; line: BrowserLine; picture: RefObject<HTMLCanvasElement | null>; agent: { id: string; name: string } | null; /** Who has the page: over one that its agent does not drive nothing is drawn. */ has: "agent" | "person" | null; /** It has handed the page over. */ asks: boolean; /** The agent's turn is over. */ ends: boolean }) {
  const manner = useManner(), now = useRef(manner), hand = useRef<Hand>(null);
  now.current = manner;
  const across = useRef<HTMLDivElement>(null), down = useRef<HTMLDivElement>(null), tip = useRef<HTMLDivElement>(null), says = useRef<HTMLDivElement>(null), words = useRef<HTMLSpanElement>(null), lift = useRef<HTMLCanvasElement>(null), glass = useRef<HTMLCanvasElement>(null), looks = useRef<HTMLDivElement>(null), sweep = useRef<HTMLDivElement>(null), dots = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const one = hand.current = new Hand({
      across: across.current!, down: down.current!, tip: tip.current!, says: says.current!, words: words.current!, lift: lift.current!, glass: glass.current!, looks: looks.current!, sweep: sweep.current!, dots: [...dots.current!.children] as HTMLElement[],
    }, picture.current!, { drawn: () => line.now().drawn, manner: () => now.current, says: t.act, holds: line.holds, near });
    // at once, and not once it is drawn anew: the next picture may be there by then
    const follow = (): void => {
      const { page, acts, drawn } = line.now();
      if (!drawn) one.redraws();
      if (page?.driven && !page.taken) one.follows(acts);
    };
    follow();
    const over = line.subscribe(follow), unwatched = line.watch(() => one.redraws()), sizes = new ResizeObserver(() => one.resizes());
    sizes.observe(picture.current!);
    return () => { over(); unwatched(); sizes.disconnect(); one.leaves(); };
  }, [line]);
  const had = useRef<typeof has>(null), was = useRef(ends);
  useLayoutEffect(() => {
    if (has !== "agent" || manner === "off") hand.current!.leaves();
    // whoever begins to use the page knows that
    if (has !== had.current && (has === "agent" ? !ends : has && asks)) hand.current!.passes(has!);
    // its turn is over, or it has left the page to nobody
    else if ((has === "agent" && ends && !was.current) || (!has && had.current === "agent" && !was.current)) hand.current!.passes("done");
    had.current = has;
    was.current = ends;
  }, [has, ends, manner]);
  return <div aria-hidden className={`${OVER} size-full overflow-hidden`}>
    <div ref={looks} className={`${OVER} rounded-lg opacity-0 shadow-[0_0_0_calc(2px/var(--near,1))_#15171b,0_0_0_calc(3.5px/var(--near,1))_#fff]`} />
    <canvas ref={lift} className={`${OVER} opacity-0 shadow-[0_8px_20px_-4px_#0008]`} />
    <canvas ref={glass} className={`agent-glass ${OVER} size-22 rounded-full opacity-0`} />
    <div ref={dots}>{Array.from({ length: 8 }, (_, i) => <i key={i} className={`${OVER} size-2 rounded-full bg-[#15171b] opacity-0 shadow-[0_0_0_1.5px_#fff]`} />)}</div>
    <div ref={sweep} data-to="agent" className={`agent-sweep ${OVER} h-full w-full opacity-0`} />
    <div ref={says} className={`group/says ${OVER} max-w-60 rounded-lg bg-pop px-2.5 py-1.5 text-xs/tight font-medium text-balance text-strong opacity-0 shadow-[0_0_0_1px_#fff,0_0_0_2.5px_#15171b,0_8px_20px_-4px_#0006]`}><span ref={words} className="block group-data-[failed=true]/says:text-blocked" /></div>
    <div ref={across} className={`${OVER} opacity-0`}><div ref={down}><div ref={tip} className={`origin-top-left ${near ? "[scale:calc(1/var(--near,1))]" : ""}`}>
      <svg viewBox="0 0 24 24" width="26" height="26" className={`-mt-0.5 -ml-1 block ${SIGN}`}><path d="M4 2.5 20 11l-7 2.2L9.4 20Z" fill="#15171b" stroke="#fff" strokeWidth="1.8" strokeLinejoin="round" /></svg>
      <span className="absolute top-4.5 left-4 block rounded-[5px] bg-pop shadow-[0_0_0_1.5px_#fff]"><Mark agent={agent} size={17} /></span>
    </div></div></div>
  </div>;
}

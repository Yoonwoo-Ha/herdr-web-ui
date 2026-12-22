import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { X } from "lucide-react";
import { flickVelocity, onDismissDroplet, onDroplet, type PressSample, type QueuedDroplet } from "../lib/droplet.ts";
import { useT } from "../lib/i18n.ts";
import { useSettingsSelector } from "../lib/settingsSelectors.ts";
import { STATUS_WORD } from "../lib/status.ts";
import { StatusMark } from "./StatusMark.tsx";
import { AgentMark } from "./AgentMark.tsx";
import { cn } from "./ui/cn.ts";
import "./Droplet.css";

const DROPLET_PROBE = "droplet-probe fixed top-0 left-0 w-0 h-0 pt-[env(safe-area-inset-top,0px)] invisible pointer-events-none";
const DROPLET_TONE = {
  blocked: "[--droplet-tone:var(--droplet-blocked)]",
  done: "[--droplet-tone:var(--droplet-done)]",
  failed: "[--droplet-tone:var(--droplet-blocked)]",
  ended: "[--droplet-tone:var(--droplet-text-dim)]",
  lost: "[--droplet-tone:var(--droplet-blocked)]",
} as const;

const REVEAL_MS = 560;
export const DROPLET_HOLD_MS = 3600;
const EXIT_MS = 820;
const DISMISS_DRAG_PX = -18;
const DISMISS_VELOCITY = -0.42;
const TAP_SLOP_PX = 6;

type Phase = "in" | "out";

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

export function Droplet({ onOpen }: { onOpen: (machineId: string, paneId: string) => void }) {
  const t = useT();
  const statusIndicators = useSettingsSelector((settings) => settings.statusIndicators);
  const [current, setCurrent] = useState<QueuedDroplet | null>(null);
  const [phase, setPhase] = useState<Phase>("in");
  const [drag, setDrag] = useState(0);
  const [top, setTop] = useState<number | null>(null);
  const [fit, setFit] = useState<number | null>(null);
  const probe = useRef<HTMLDivElement | null>(null);
  const card = useRef<HTMLButtonElement | null>(null);
  const pending = useRef<QueuedDroplet | null>(null);
  const currentRef = useRef(current); currentRef.current = current;
  const phaseRef = useRef(phase); phaseRef.current = phase;
  const holdTimer = useRef<number | null>(null);
  const exitTimer = useRef<number | null>(null);
  // a press that dragged ends in a click on a mouse: that click is not a tap
  const dragged = useRef(false);
  const press = useRef<{ id: number; y: number; samples: PressSample[]; moved: boolean } | null>(null);

  useLayoutEffect(() => {
    const header = document.querySelector<HTMLElement>(".app-header");
    const measure = () => {
      const safeTop = Number.parseFloat(getComputedStyle(probe.current!).paddingTop) || 0;
      // the foldable iPhone's cover display stands the header up as a side column the screen's height
      // (styles.css, data-fold-cover): the bar above the content there is the tab row the menu heads
      const bar = document.documentElement.dataset.foldCover === undefined ? header : document.getElementById("drawer-toggle");
      setTop(Math.max(safeTop, bar?.getBoundingClientRect().bottom ?? 0) + 12);
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (header) observer.observe(header);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, []);

  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const measure = () => setFit(Math.ceil(element.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [current]);

  const clearHold = () => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    holdTimer.current = null;
  };

  const leave = useCallback(() => {
    if (!currentRef.current || phaseRef.current === "out") return;
    clearHold();
    setPhase("out");
    phaseRef.current = "out";
    exitTimer.current = window.setTimeout(() => {
      exitTimer.current = null;
      const next = pending.current;
      pending.current = null;
      setDrag(0);
      currentRef.current = next;
      setCurrent(next);
      setPhase("in");
      phaseRef.current = "in";
    }, reducedMotion() ? 160 : EXIT_MS);
  }, []);

  const hold = useCallback((ms: number) => {
    clearHold();
    holdTimer.current = window.setTimeout(leave, ms);
  }, [leave]);

  useEffect(() => onDroplet((notice) => {
    if (!currentRef.current) {
      currentRef.current = notice;
      setCurrent(notice);
      setPhase("in");
      phaseRef.current = "in";
      return;
    }
    pending.current = notice;
    leave();
  }), [leave]);

  useEffect(() => onDismissDroplet((machineId, paneId, kind) => {
    const matches = (notice: QueuedDroplet | null) =>
      notice?.kind === kind && notice.machineId === machineId && notice.paneId === paneId;
    if (matches(pending.current)) pending.current = null;
    if (matches(currentRef.current)) leave();
  }), [leave]);

  useEffect(() => {
    if (!current || phase !== "in") return;
    hold(REVEAL_MS + DROPLET_HOLD_MS);
  }, [current, phase, hold]);

  useEffect(() => () => {
    clearHold();
    if (exitTimer.current !== null) window.clearTimeout(exitTimer.current);
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    // a right-click ends in no click: holding for it would leave the card up for good
    if (phaseRef.current === "out" || event.button !== 0) return;
    dragged.current = false;
    press.current = { id: event.pointerId, y: event.clientY, samples: [{ y: event.clientY, t: event.timeStamp }], moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    clearHold();
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    if (!p || p.id !== event.pointerId) return;
    const dy = event.clientY - p.y;
    if (Math.abs(dy) > TAP_SLOP_PX) p.moved = true;
    p.samples.push({ y: event.clientY, t: event.timeStamp });
    setDrag(Math.max(-120, Math.min(24, dy < 0 ? dy : dy * 0.35)));
  };
  const endPress = (event: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const p = press.current;
    if (!p || p.id !== event.pointerId) return;
    press.current = null;
    const dy = event.clientY - p.y;
    const velocity = flickVelocity(p.samples, event.clientY, event.timeStamp);
    if (!cancelled && !p.moved) return;
    dragged.current = true;
    if (!cancelled && (dy <= DISMISS_DRAG_PX || velocity <= DISMISS_VELOCITY)) {
      leave();
      return;
    }
    setDrag(0);
    hold(DROPLET_HOLD_MS);
  };

  if (!current) return <div ref={probe} className={DROPLET_PROBE} aria-hidden="true" />;
  const what = t({ blocked: STATUS_WORD.blocked, done: STATUS_WORD.done, failed: STATUS_WORD.failed, ended: "terminal ended", lost: "all terminals stopped, likely out of memory" }[current.kind]);
  const detail = current.machine ? `${current.machine} · ${what}` : what;
  // a PC's own notice names no pane to open: a tap only dismisses it
  const opens = current.paneId !== "";
  const dragTransition = drag === 0 && "[transition:translate_240ms_var(--ease-out)] motion-reduce:transition-none";
  return (
    <div
      className={cn("droplet fixed inset-x-0 top-0 h-0 z-[var(--z-droplet)] pointer-events-none", DROPLET_TONE[current.kind])}
      role={current.kind === "ended" || current.kind === "lost" ? "status" : undefined}
      data-phase={phase}
      data-kind={current.kind}
      data-dragging={drag !== 0 ? "" : undefined}
      style={{ "--droplet-drag": `${drag}px`, "--droplet-top": `${top ?? 12}px`, ...(fit === null ? {} : { "--droplet-fit": `${fit}px` }), visibility: top === null ? "hidden" : "visible" } as CSSProperties}
      key={current.id}
    >
      <div ref={probe} className={DROPLET_PROBE} aria-hidden="true" />
      <svg className="droplet-defs absolute w-0 h-0" width="0" height="0" aria-hidden="true" focusable="false">
        <filter id="droplet-goo" x="-50%" y="-50%" width="200%" height="200%" colorInterpolationFilters="sRGB">
          <feGaussianBlur in="SourceGraphic" stdDeviation="9" result="blur" />
          <feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9" />
        </filter>
      </svg>
      <div className="droplet-goo absolute inset-x-0 top-0 h-[calc(var(--droplet-top)+var(--droplet-h)+var(--space-8))] [filter:url(#droplet-goo)_drop-shadow(0_10px_14px_var(--droplet-shadow))] motion-reduce:[filter:drop-shadow(0_10px_14px_var(--droplet-shadow))]" aria-hidden="true">
        <span className={cn("droplet-blob absolute inset-x-0 top-[var(--droplet-top)] mx-auto w-[var(--droplet-w)] h-[var(--droplet-h)] rounded-[var(--droplet-radius)] bg-[var(--droplet-bg)] [translate:0_var(--droplet-drag,0px)]", dragTransition)} />
      </div>
      <button
        type="button"
        ref={card}
        className={cn(
          "droplet-card absolute inset-x-0 top-[var(--droplet-top)] mx-auto w-[var(--droplet-w)] h-[var(--droplet-h)] rounded-[var(--droplet-radius)] [translate:0_var(--droplet-drag,0px)] grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-[var(--space-3)] py-0 pr-[calc(var(--droplet-close)+var(--droplet-close-inset)+var(--space-3))] pl-[var(--space-4)] border-0 bg-transparent text-[var(--droplet-text)] text-left cursor-pointer pointer-events-auto touch-none [-webkit-tap-highlight-color:transparent] before:content-[''] before:absolute before:inset-0 before:rounded-[inherit] before:shadow-[inset_0_0_0_1px_var(--droplet-ring)] before:pointer-events-none focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] [@media(max-width:768px)]:grid-cols-[auto_minmax(0,1fr)] [@media(max-width:768px)]:gap-[var(--space-2)] [@media(max-width:768px)]:w-max [@media(max-width:768px)]:max-w-[var(--droplet-max)] [@media(max-width:768px)]:pr-[calc(var(--droplet-close)+var(--droplet-close-inset)+var(--space-2))] [@media(max-width:768px)]:pl-[var(--space-2)] forced-colors:border forced-colors:border-solid",
          dragTransition,
        )}
        aria-label={opens ? `${current.title}, ${detail}. ${t("Open pane")}` : `${current.title}, ${detail}`}
        onClick={() => {
          if (dragged.current) {
            dragged.current = false;
            return;
          }
          if (phaseRef.current === "out") return;
          if (opens) onOpen(current.machineId, current.paneId);
          leave();
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => endPress(event, false)}
        onPointerCancel={(event) => endPress(event, true)}
      >
        <span className="droplet-mark inline-flex items-center justify-center w-8 h-8 rounded-pill bg-[var(--droplet-mark-bg)] [@media(max-width:768px)]:w-7 [@media(max-width:768px)]:h-7 [@media(max-width:768px)]:[&_svg]:w-[var(--icon-size)] [@media(max-width:768px)]:[&_svg]:h-[var(--icon-size)]">
          {current.agent ? <AgentMark agent={current.agent} size={22} /> : <span className="droplet-mark-blank w-[var(--space-2-5)] h-[var(--space-2-5)] rounded-pill bg-[var(--droplet-text-dim)]" />}
        </span>
        <span className="droplet-text flex flex-col min-w-0 gap-[var(--space-half)] [@media(max-width:768px)]:flex-row [@media(max-width:768px)]:items-baseline [@media(max-width:768px)]:gap-[var(--space-1-5)]">
          <span className="droplet-title overflow-hidden text-md font-semibold leading-[var(--lh-tight)] whitespace-nowrap text-ellipsis [@media(max-width:768px)]:min-w-0">{current.title}</span>
          <span className="droplet-detail overflow-hidden text-xs leading-[var(--lh-tight)] whitespace-nowrap text-ellipsis text-[var(--droplet-tone)] [@media(max-width:768px)]:flex-none [@media(max-width:768px)]:text-sm">{detail}</span>
        </span>
        {current.kind === "blocked" || current.kind === "done" || current.kind === "failed"
          ? <span className="droplet-dot droplet-state inline-flex items-center justify-center w-auto min-w-2 h-auto rounded-none bg-transparent text-[var(--droplet-tone)] [&>.sidebar-status-glyph]:text-inherit [@media(max-width:768px)]:hidden" data-status={current.kind} aria-hidden="true"><StatusMark status={current.kind} indicators={statusIndicators} /></span>
          : <span className="droplet-dot w-2 h-2 rounded-pill bg-[var(--droplet-tone)] [@media(max-width:768px)]:hidden" aria-hidden="true" />}
      </button>
      <button
        type="button"
        className={cn(
          "droplet-close absolute top-[calc(var(--droplet-top)+(var(--droplet-h)-var(--droplet-close))/2)] left-[calc(50%+var(--droplet-w)/2-var(--droplet-close)-var(--droplet-close-inset))] inline-flex items-center justify-center w-[var(--droplet-close)] h-[var(--droplet-close)] p-0 border-0 rounded-pill bg-transparent text-[var(--droplet-text-dim)] cursor-pointer [translate:0_var(--droplet-drag,0px)] [-webkit-tap-highlight-color:transparent] hover-fine:hover:bg-[var(--droplet-mark-bg)] hover-fine:hover:text-[var(--droplet-text)] focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] pointer-coarse:before:content-[''] pointer-coarse:before:absolute pointer-coarse:before:top-1/2 pointer-coarse:before:left-1/2 pointer-coarse:before:-translate-x-1/2 pointer-coarse:before:-translate-y-1/2 pointer-coarse:before:w-[var(--touch-target)] pointer-coarse:before:h-[var(--touch-target)]",
          phase === "out" ? "pointer-events-none" : "pointer-events-auto",
          dragTransition,
        )}
        aria-label={t("Dismiss")}
        title={t("Dismiss")}
        onClick={leave}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

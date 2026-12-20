import type { AnimationEvent, ReactNode } from "react";
import { Check, TriangleAlert } from "lucide-react";

import { indicatorGlyph, type KnownStatus, type StatusIndicators } from "../lib/status.ts";
import { useVisibleAnimation, VISIBLE_ANIMATION_VAR } from "../lib/visibleAnimation.ts";
import "./StatusMark.css";

const pendingBreath = new Set<HTMLElement>();
let breathScheduled = false;

function flushBreath(): void {
  breathScheduled = false;
  const batch = [...pendingBreath];
  pendingBreath.clear();
  const animations: Animation[] = [];
  for (const element of batch) {
    if (!element.isConnected || element.style.getPropertyValue(VISIBLE_ANIMATION_VAR) === "paused") continue;
    for (const animation of element.getAnimations()) animations.push(animation);
  }
  for (const animation of animations) animation.startTime = 0;
}

function alignBreath(element: HTMLElement) {
  if (element.style.getPropertyValue(VISIBLE_ANIMATION_VAR) === "paused") return;
  if (typeof document === "undefined" || typeof document.getAnimations !== "function") {
    for (const animation of element.getAnimations()) animation.startTime = 0;
    return;
  }
  pendingBreath.add(element);
  if (breathScheduled) return;
  breathScheduled = true;
  requestAnimationFrame(() => {
    setTimeout(flushBreath, 0);
  });
}

function alignOnStart(event: AnimationEvent<HTMLSpanElement>) {
  // Setting startTime can start a CSS animation even when it was created paused.
  const element = event.currentTarget;
  if (event.animationName === "sidebar-breathe" && element.style.getPropertyValue(VISIBLE_ANIMATION_VAR) !== "paused") {
    alignBreath(element);
  }
}

/**
 * The one mark of an agent's state, for every list that draws it (the sidebar's rows, the tab strip): its parent
 * carries `data-status` and the colour. Classic weighs each state by how much it asks of the user: a "?" asks, a
 * warning triangle is a turn that failed, a check is a finish nobody read, a dot that breathes works, a ring that
 * holds still waits on its turn's background work, and ready draws nothing. Dots and Symbols draw herdr's TUI glyph for every state (lib/status.ts).
 */
export function StatusMark({ status, indicators }: { status: KnownStatus; indicators: StatusIndicators }): ReactNode {
  const working = status === "working";
  const visibleRef = useVisibleAnimation(working, alignBreath);
  const breathes = working ? alignOnStart : undefined;
  if (indicators !== "classic") return <span ref={working ? visibleRef : undefined} className="sidebar-status-glyph font-mono text-sm font-[var(--fw-semibold)] leading-none" aria-hidden="true" onAnimationStart={breathes}>{indicatorGlyph(status, indicators)}</span>;
  if (status === "blocked") return <span className="sidebar-status-mark" aria-hidden="true">?</span>;
  if (status === "failed") return <TriangleAlert className="sidebar-status-alert flex-none w-[var(--icon-size-sm)] h-[var(--icon-size-sm)]" aria-hidden="true" />;
  if (status === "done") {
    return (
      <span className="sidebar-status-dot sidebar-status-done inline-flex items-center justify-center w-auto h-auto rounded-none bg-transparent" aria-hidden="true">
        <Check className="w-[var(--icon-size-sm)] h-[var(--icon-size-sm)] flex-none [.sidebar-rail-status_&]:w-[var(--icon-size-xs)] [.sidebar-rail-status_&]:h-[var(--icon-size-xs)]" strokeWidth={2.25} aria-hidden="true" />
      </span>
    );
  }
  if (status === "working" || status === "waiting") return <span ref={working ? visibleRef : undefined} className="sidebar-status-dot" aria-hidden="true" onAnimationStart={breathes} />;
  return null;
}

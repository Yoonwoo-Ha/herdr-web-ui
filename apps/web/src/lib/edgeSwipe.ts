import { DRAWER_EASE, gpuTranslateX, prefersReducedMotion, settleDurationMs, smoothVelocity } from "./drawerMotion.ts";
import { LAYOUT_SCROLL_START, LAYOUT_SCROLL_END } from "./layoutScroll.ts";
import { claimTouchStroke, terminalTouchSelections } from "./touchClaim.ts";

/*
 * The workspace drawer follows a phone's finger: a rightward swipe opens it, as the menu button
 * does, and a swipe to the left closes it again. Away from the left edge the opening angle is
 * flatter. Only at the drawer's
 * width (<=768px, styles.css) and only for a mostly horizontal stroke, so the terminal's
 * one-finger scrolling and the transcript's vertical scrolling keep working.
 *
 * While the finger is down the drawer is under it, as an iPhone's is: it moves with the
 * stroke rather than playing a slide of its own, and where it is let go, and how fast, decide
 * whether it stays open (`drawerSettles`).
 */

/** Inside this left edge, an opening stroke keeps the looser horizontal angle. */
export const EDGE_PX = 24;
export const SWIPE_PX = 56;
const SLOP_PX = 10;
export const FLING_SPEED = 0.35;
const REST_MS = 100;

export function drawerSettleMs(remaining: number, speed: number): number {
  return settleDurationMs(remaining, speed);
}

export type SwipeVerdict = "open" | "close" | "claim" | "pending" | "ignore";

export function swipeVerdict(drawerOpen: boolean, startX: number, dx: number, dy: number): SwipeVerdict {
  if (Math.abs(dx) < SLOP_PX && Math.abs(dy) < SLOP_PX) return "pending";
  if (Math.abs(dy) >= Math.abs(dx)) return "ignore";
  if (!drawerOpen && dx > 0) {
    if (startX > EDGE_PX && dx < 2 * Math.abs(dy)) return "ignore";
    // Interior strokes may still become a page scroll: do not cancel their first flat move.
    if (startX > EDGE_PX && dx < SWIPE_PX) return "pending";
    return dx >= SWIPE_PX ? "open" : "claim";
  }
  if (drawerOpen && dx < 0) return -dx >= SWIPE_PX ? "close" : "claim";
  return "ignore";
}

export function drawerSettles(shown: number, width: number, speed: number): boolean {
  if (speed >= FLING_SPEED) return true;
  if (speed <= -FLING_SPEED) return false;
  return shown > width / 2;
}

const MODAL = "[aria-modal='true']:not(#workspace-drawer), dialog[open]";

/** Something under the finger scrolled sideways, a code block or a table: a swipe right scrolls it back. */
function scrolledAside(target: EventTarget | null): boolean {
  for (let node = target as HTMLElement | null; node; node = node.parentElement) {
    if (node.scrollLeft > 0 && node.scrollWidth > node.clientWidth) return true;
  }
  return false;
}

/** A finger on a text field edits its text: a sideways stroke there moves the caret or the selection. */
function editable(target: EventTarget | null): boolean {
  for (let node = target as HTMLElement | null; node; node = node.parentElement) {
    if (node.isContentEditable === true || /^(?:INPUT|TEXTAREA|SELECT)$/.test(node.tagName ?? "")) return true;
  }
  return false;
}

/** A split divider owns sideways drags, including strokes on its child elements. */
function onDivider(target: EventTarget | null): boolean {
  for (let node = target as HTMLElement | null; node; node = node.parentElement) {
    if (node.getAttribute?.("role") === "separator") return true;
  }
  return false;
}

/** Text is selected (the transcript's, a long press in the gutter): a stroke drags its handles. */
function selecting(): boolean {
  const selection = document.getSelection?.() ?? null;
  return selection !== null && !selection.isCollapsed;
}

/** Native scrolling or a terminal grid pan that already started keeps the gesture. */
function scrollOrigins(target: EventTarget | null): { node: HTMLElement; top: number; left: number; maxTop: number; depth: number; x: boolean; y: boolean }[] {
  const origins: ReturnType<typeof scrollOrigins> = [];
  for (let node = target as HTMLElement | null; node; node = node.parentElement) {
    const style = typeof getComputedStyle === "function" ? getComputedStyle(node) : null;
    const x = style ? /^(auto|scroll)$/.test(style.overflowX) : node.scrollWidth > node.clientWidth;
    const y = style ? /^(auto|scroll)$/.test(style.overflowY) : node.scrollHeight > node.clientHeight;
    if (x || y) origins.push({ node, top: node.scrollTop, left: node.scrollLeft,
      maxTop: Math.max(0, node.scrollHeight - node.clientHeight), depth: 0, x, y });
  }
  return origins;
}

let activeCancelSettle: ((targetOpen?: boolean) => void) | null = null;

/** Aborts any in-flight swipe release glide whose target differs from `targetOpen` (or always if omitted). */
export function cancelDrawerSwipeSettle(targetOpen?: boolean): void {
  activeCancelSettle?.(targetOpen);
}

/** Listens on the whole document; returns the cleanup. */
export function watchDrawerSwipe(isOpen: () => boolean, setOpen: (open: boolean) => void, canOpen: () => boolean): () => void {
  const narrow = window.matchMedia("(max-width: 768px)");
  type Stroke = { x: number; y: number; open: boolean; at: number; path: EventTarget[];
    scrolls: ReturnType<typeof scrollOrigins>; pageX: number; pageY: number };
  let start: Stroke | null = null;
  // a recognised swipe owns the stroke until the finger lifts, after the drawer moved too
  let claimed = false;
  let done = false;
  let state = false;
  let follow: { drawer: HTMLElement; scrim: HTMLElement | null; width: number; baseShown: number; originDx: number; shown: number; x: number; at: number; speed: number } | null = null;
  let pendingSettle: { drawer: HTMLElement; scrim: HTMLElement | null; width: number; targetOpen: boolean; abort: (mode: "finish" | "hold" | "discard") => void } | null = null;
  let caughtSettle: { drawer: HTMLElement; scrim: HTMLElement | null; width: number; shown: number; targetOpen: boolean } | null = null;
  let prewarmedDrawer: HTMLElement | null = null;
  let touchOrigin: EventTarget | undefined;
  // Touch events keep their original target even when a streaming render removes it.
  const moveAtOrigin: EventListener = (event) => {
    if (!event.composedPath().includes(document)) onMove(event as TouchEvent);
  };
  const endAtOrigin: EventListener = (event) => {
    if (!event.composedPath().includes(document)) onEnd(event as TouchEvent);
  };
  const clearTouchOrigin = (): void => {
    touchOrigin?.removeEventListener?.("touchmove", moveAtOrigin, { capture: true });
    touchOrigin?.removeEventListener?.("touchend", endAtOrigin, { capture: true });
    touchOrigin?.removeEventListener?.("touchcancel", endAtOrigin, { capture: true });
    touchOrigin = undefined;
  };
  let restoreScroll: (() => void) | null = null;
  const unlockScroll = (): void => {
    const restore = restoreScroll;
    restoreScroll = null;
    restore?.();
  };
  const lockScroll = (origins: ReturnType<typeof scrollOrigins>): void => {
    const saved: { style: CSSStyleDeclaration; property: string; value: string; priority: string }[] = [];
    for (const { node, x, y } of origins) {
      const style = node.style;
      if (!style) continue;
      for (const property of [...(x ? ["overflow-x"] : []), ...(y ? ["overflow-y"] : [])]) {
        saved.push({ style, property, value: style.getPropertyValue(property), priority: style.getPropertyPriority(property) });
      }
    }
    // Capture every original axis before changing a shorthand, and register restoration before
    // the first write so a partially applied lock that throws cannot leave a scroller locked.
    restoreScroll = () => {
      for (const { style, property, value, priority } of saved) {
        if (value) style.setProperty(property, value, priority);
        else style.removeProperty(property);
      }
    };
    for (const { style, property } of saved) style.setProperty(property, "hidden", "important");
  };
  const clearInline = (drawer: HTMLElement, scrim: HTMLElement | null): void => {
    drawer.style.transition = "";
    drawer.style.visibility = "";
    drawer.style.transform = "";
    drawer.removeAttribute?.("data-dragging");
    if (scrim !== null) { scrim.style.transition = ""; scrim.style.opacity = ""; scrim.style.pointerEvents = ""; }
  };
  const clearPrewarm = (): void => {
    const warmed = prewarmedDrawer;
    prewarmedDrawer = null;
    if (warmed !== null && follow?.drawer !== warmed) {
      warmed.style.transition = "";
      warmed.style.visibility = "";
    }
  };
  const discardSettle = (targetOpen?: boolean): void => {
    const active = pendingSettle;
    if (active !== null && (targetOpen === undefined || active.targetOpen !== targetOpen)) {
      pendingSettle = null;
      active.abort("discard");
    }
    const caught = caughtSettle;
    if (caught !== null && (targetOpen === undefined || caught.targetOpen !== targetOpen)) {
      caughtSettle = null;
      clearInline(caught.drawer, caught.scrim);
    }
  };
  /** Commits React drawer state (if not already committed) and clears inline overrides once `.is-open` matches `open`. */
  const commitAndClear = (drawer: HTMLElement, scrim: HTMLElement | null, width: number, open: boolean, commitOpen: boolean): void => {
    if (commitOpen) { state = open; setOpen(open); }
    const waitNeeded = typeof drawer.classList?.contains === "function"
      && typeof requestAnimationFrame === "function"
      && drawer.classList.contains("is-open") !== open;
    if (!waitNeeded) {
      clearInline(drawer, scrim);
      return;
    }
    drawer.style.transition = "none";
    drawer.style.visibility = open ? "visible" : "hidden";
    drawer.style.transform = open ? "translate3d(0, 0, 0)" : "translate3d(-100%, 0, 0)";
    if (scrim !== null) {
      scrim.style.transition = "none";
      scrim.style.opacity = open ? "1" : "0";
    }
    let raf = 0;
    let tries = 0;
    const stop = (mode: "finish" | "hold" | "discard"): void => {
      if (raf !== 0) { cancelAnimationFrame(raf); raf = 0; }
      pendingSettle = null;
      if (mode !== "hold") clearInline(drawer, scrim);
    };
    const waitCommit = (): void => {
      raf = 0;
      if (!narrow.matches || drawer.classList.contains("is-open") === open || ++tries >= 6) {
        stop("finish");
        return;
      }
      raf = requestAnimationFrame(waitCommit);
    };
    pendingSettle = { drawer, scrim, width, targetOpen: open, abort: stop };
    raf = requestAnimationFrame(waitCommit);
  };
  /** Runs the GPU release glide from `shown` to `open`, committing React state immediately on lift. */
  const startSettle = (drawer: HTMLElement, scrim: HTMLElement | null, width: number, shown: number, open: boolean, speed: number): void => {
    const remaining = open ? width - shown : shown;
    const ms = prefersReducedMotion() || typeof drawer.addEventListener !== "function" ? 0 : drawerSettleMs(remaining, speed);
    const commitOpen = open !== state;
    if (ms <= 0) {
      commitAndClear(drawer, scrim, width, open, commitOpen);
      return;
    }
    drawer.getBoundingClientRect();
    drawer.style.transition = `transform ${ms}ms ${DRAWER_EASE}`;
    drawer.style.visibility = "visible";
    drawer.style.transform = open ? "translate3d(0, 0, 0)" : "translate3d(-100%, 0, 0)";
    if (scrim !== null) {
      scrim.style.transition = `opacity ${ms}ms ${DRAWER_EASE}`;
      scrim.style.opacity = open ? "1" : "0";
      scrim.style.pointerEvents = open ? "auto" : "none";
    }
    let settled = false;
    const finish = (mode: "finish" | "hold" | "discard" = "finish"): void => {
      if (settled) return;
      settled = true;
      pendingSettle = null;
      globalThis.clearTimeout(timer);
      drawer.removeEventListener("transitionend", onTransitionEnd);
      if (mode === "hold") return;
      if (mode === "discard" || !narrow.matches) { clearInline(drawer, scrim); return; }
      commitAndClear(drawer, scrim, width, open, false);
    };
    const onTransitionEnd = (e: Event): void => {
      if (e.target === drawer) finish("finish");
    };
    const timer = globalThis.setTimeout(() => finish("finish"), ms + 60);
    drawer.addEventListener("transitionend", onTransitionEnd);
    pendingSettle = { drawer, scrim, width, targetOpen: open, abort: finish };
    if (commitOpen) { state = open; setOpen(open); }
  };
  const onStart = (event: TouchEvent): void => {
    clearTouchOrigin();
    unlockScroll();
    clearPrewarm();
    // the last stroke still holds the drawer: a second finger, or its end never came (the element
    // it began on left the page and took its touches with it). End it first so any settle it starts
    // is captured by the hold path right below instead of racing with the new stroke.
    const endedFollow = follow !== null ? onEnd() : undefined;
    let caught: { drawer: HTMLElement; scrim: HTMLElement | null; width: number; shown: number; targetOpen: boolean } | null = null;
    if (pendingSettle !== null) {
      const active = pendingSettle;
      pendingSettle = null;
      const rect = active.drawer.getBoundingClientRect();
      const width = rect.width > 0 ? rect.width : active.width;
      const shown = width > 0 ? Math.min(width, Math.max(0, width + rect.left)) : (active.targetOpen ? width : 0);
      const remaining = active.targetOpen ? width - shown : shown;
      if (remaining <= 1) {
        active.abort("finish");
      } else {
        active.abort("hold");
        caught = { drawer: active.drawer, scrim: active.scrim, width, shown, targetOpen: active.targetOpen };
      }
    } else if (caughtSettle !== null) {
      caught = caughtSettle;
      caughtSettle = null;
    }
    const touch = event.touches[0];
    const open = caught !== null ? caught.targetOpen : (endedFollow !== undefined ? endedFollow : isOpen());
    start = event.touches.length === 1 && touch && narrow.matches && document.querySelector(MODAL) === null && (open || (canOpen() && !scrolledAside(event.target) && !onDivider(event.target)))
      && !editable(event.target) && !selecting()
      ? { x: touch.clientX, y: touch.clientY, open, at: event.timeStamp,
        path: event.composedPath?.() ?? (event.target ? [event.target] : []),
        scrolls: !open && touch.clientX > EDGE_PX ? scrollOrigins(event.target) : [],
        pageX: window.scrollX ?? 0, pageY: window.scrollY ?? 0 } : null;
    claimed = false;
    done = false;
    state = open;
    follow = null;
    if (caught !== null) {
      if (start === null) {
        if (!narrow.matches) clearInline(caught.drawer, caught.scrim);
        else startSettle(caught.drawer, caught.scrim, caught.width, caught.shown, caught.targetOpen, 0);
      } else {
        caught.drawer.style.transition = "none";
        caught.drawer.style.visibility = "visible";
        caught.drawer.style.transform = gpuTranslateX(caught.shown - caught.width);
        caught.drawer.setAttribute?.("data-dragging", "");
        if (caught.scrim !== null) {
          caught.scrim.style.transition = "none";
          caught.scrim.style.opacity = String(caught.shown / Math.max(1, caught.width));
        }
        caughtSettle = { drawer: caught.drawer, scrim: caught.scrim, width: caught.width, shown: caught.shown, targetOpen: caught.targetOpen };
      }
    }
    // Pre-warm the closed drawer's GPU backing texture during the 10px edge slop window while it is
    // still off-screen at -100% (with box-shadow suppressed until data-dragging starts) so Frame 1
    // of visible motion never stalls rasterizing the sidebar.
    if (start !== null && !open && caught === null && touch && touch.clientX <= EDGE_PX) {
      const drawer = document.getElementById?.("workspace-drawer") ?? null;
      if (drawer !== null) {
        drawer.style.transition = "none";
        drawer.style.visibility = "visible";
        prewarmedDrawer = drawer;
      }
    }
    touchOrigin = start?.path[0];
    touchOrigin?.addEventListener?.("touchmove", moveAtOrigin, { capture: true, passive: false });
    touchOrigin?.addEventListener?.("touchend", endAtOrigin, { capture: true, passive: true });
    touchOrigin?.addEventListener?.("touchcancel", endAtOrigin, { capture: true, passive: true });
  };
  const pageScrolled = (): boolean => {
    const stroke = start;
    return stroke !== null && !stroke.open && stroke.x > EDGE_PX && (
    stroke.scrolls.some((origin) => {
      const { node } = origin;
      if (origin.depth > 0) return false;
      const maxTop = Math.max(0, node.scrollHeight - node.clientHeight);
      // A shorter transcript clamps a view past its new end before any JS scroll write.
      // Only that unavoidable bound correction is automatic without an explicit layout signal.
      if (origin.y && maxTop < origin.maxTop && origin.top > maxTop
          && Math.abs(node.scrollTop - maxTop) <= 1) {
        origin.top = node.scrollTop;
        origin.maxTop = maxTop;
      }
      if (node.scrollTop === origin.top) origin.maxTop = maxTop;
      return (origin.y && node.scrollTop !== origin.top) || (origin.x && node.scrollLeft !== origin.left);
    })
    || (window.scrollX ?? 0) !== stroke.pageX || (window.scrollY ?? 0) !== stroke.pageY
    );
  };
  const onMove = (event: TouchEvent): void => {
    try {
      const touch = event.touches[0];
      if (start === null || !touch) return;
      // The shell can disappear between touchstart and the claim.
      if (!start.open && !canOpen()) { onEnd(undefined, false); return; }
      if (pageScrolled()) { onEnd(undefined, false); return; }
      // the screen turned wide mid-stroke: there is no drawer to swipe any more
      if (!narrow.matches) { onEnd(); return; }
      // a selection begun mid-stroke is the finger's: until the drawer moved, the stroke goes back
      if (!done && (selecting() || start.path.some((node) => terminalTouchSelections.get(node) === "selecting"))) { onEnd(); return; }
      const verdict = done ? "claim" : swipeVerdict(start.open, start.x, touch.clientX - start.x, touch.clientY - start.y);
      // a stroke that was already the drawer's stays so when it comes back near where it started;
      // one that never was waits for a direction. Until the drawer moves, a stroke that turns to
      // scrolling goes back to the page, so the terminal's one-finger scroll is not held up
      if (!claimed && verdict === "pending") return;
      // A long press can open a sheet while the stroke is still waiting for the drawer to move.
      if (verdict === "ignore" || (!done && document.querySelector(MODAL) !== null)) { onEnd(); return; }
      // The first captured move might never cross the open/close distance. Its terminal
      // hold must not start selecting while the drawer follows the finger.
      if (!claimed) {
        for (const node of start.path) {
          const hold = terminalTouchSelections.get(node);
          if (typeof hold === "function") hold();
        }
      }
      claimed = true;
      // a recognised swipe belongs to the drawer, not to the terminal or list under the finger
      // After an uncancelled first move Chromium may send non-cancelable moves even on a
      // horizontal stroke that scrolls nothing. The direction test still decides ownership.
      if (event.cancelable !== false) event.preventDefault();
      event.stopPropagation();
      if (!done && (verdict === "open" || verdict === "close")) {
        // Pending interior moves reached the terminal. Cancel their queued/remainder work before
        // showing the drawer, while still letting end/cancel reach every consumer for cleanup.
        if (!start.open && start.x > EDGE_PX) {
          // No scroll has won before this claim. Freeze native scrolling for the held stroke;
          // instant layout writes can still follow streaming text through overflow:hidden.
          const target = start.path.find((node) => (node as Node).isConnected !== false) ?? null;
          start.scrolls = scrollOrigins(target);
          lockScroll(start.scrolls);
          claimTouchStroke(start.path);
        }
        state = verdict === "open";
        setOpen(state);
        done = true;
      }
      track(touch.clientX - start.x, touch.clientX, event.timeStamp);
    } catch (error) {
      try { onEnd(undefined, false); }
      finally { unlockScroll(); }
      throw error;
    }
  };
  const track = (dx: number, x: number, at: number): void => {
    if (start === null) return;
    if (follow === null) {
      const drawer = document.getElementById?.("workspace-drawer") ?? null;
      if (drawer === null) return;
      const scrim = document.querySelector<HTMLElement>(".scrim");
      // a flick may lift after one move: its speed so far is measured from where the finger came down
      const speed = at > start.at ? (x - start.x) / (at - start.at) : 0;
      const width = drawer.getBoundingClientRect().width;
      // Interior openings wait SWIPE_PX before claiming; start tracking from 0 so the drawer
      // emerges smoothly under the finger instead of jumping 56px onto screen in one frame.
      const originDx = !start.open && start.x > EDGE_PX ? dx : 0;
      const caught = caughtSettle;
      caughtSettle = null;
      const baseShown = caught !== null ? caught.shown : (start.open ? width : 0);
      prewarmedDrawer = null;
      follow = { drawer, scrim, width, baseShown, originDx, shown: baseShown, x, at, speed };
      drawer.style.transition = "none";
      drawer.style.visibility = "visible";
      drawer.setAttribute?.("data-dragging", "");
      if (scrim !== null) scrim.style.transition = "none";
    }
    const shown = Math.min(follow.width, Math.max(0, follow.baseShown + (dx - follow.originDx)));
    if (at > follow.at) follow.speed = smoothVelocity(follow.speed, (x - follow.x) / (at - follow.at));
    follow.shown = shown;
    follow.x = x;
    follow.at = at;
    follow.drawer.style.transform = gpuTranslateX(shown - follow.width);
    if (follow.scrim !== null) follow.scrim.style.opacity = String(shown / Math.max(1, follow.width));
  };
  /** Ends the stroke; returns what the drawer is set to now. */
  const onEnd = (event?: TouchEvent, forcedState?: boolean): boolean => {
    clearTouchOrigin();
    const held = follow;
    const resume = caughtSettle;
    caughtSettle = null;
    try {
      if (forcedState === undefined && pageScrolled()) forcedState = false;
    } finally { unlockScroll(); }
    // Near the right edge there may be too little room to reveal half the drawer. Reaching
    // the interior opening threshold is enough, unless the finger flicked back to close it.
    const interiorOpening = start !== null && !start.open && start.x > EDGE_PX && held !== null && held.x - start.x >= SWIPE_PX;
    start = null;
    claimed = false;
    done = false;
    follow = null;
    clearPrewarm();
    if (held === null) {
      if (resume !== null) {
        const tappedScrim = event?.type === "touchend" && resume.targetOpen && resume.scrim !== null
          && (event.target === resume.scrim || (typeof resume.scrim.contains === "function" && event.target instanceof Node && resume.scrim.contains(event.target)));
        const target = forcedState ?? (tappedScrim ? false : resume.targetOpen);
        if (!narrow.matches) clearInline(resume.drawer, resume.scrim);
        else startSettle(resume.drawer, resume.scrim, resume.width, resume.shown, target, 0);
        return target;
      }
      if (forcedState !== undefined && forcedState !== state) { state = forcedState; setOpen(state); }
      return state;
    }
    // a finger that rested before it lifted, or a stroke handed back mid-way, flicks nothing
    const rested = event === undefined || event.timeStamp - held.at > REST_MS;
    const speed = rested ? 0 : held.speed;
    const open = forcedState ?? ((interiorOpening && speed > -FLING_SPEED) || drawerSettles(held.shown, held.width, speed));
    startSettle(held.drawer, held.scrim, held.width, held.shown, open, speed);
    return open;
  };
  // A compositor update can arrive after the claiming move. While held, actual movement
  // still yields if the native lock failed. After lift, automatic receipts may scroll freely.
  const onScroll = (): void => { if (pageScrolled()) onEnd(undefined, false); };
  // Check first: a pending native scroll cannot be hidden by the layout's next absolute write.
  const onLayoutStart = (event: Event): void => {
    const origin = start?.scrolls.find(({ node }) => node === event.target);
    if (!origin) return;
    if (origin.depth === 0 && pageScrolled()) { onEnd(undefined, false); return; }
    origin.depth++;
  };
  const onLayoutEnd = (event: Event): void => {
    const origin = start?.scrolls.find(({ node }) => node === event.target);
    if (origin && origin.depth > 0 && --origin.depth === 0) {
      origin.top = origin.node.scrollTop;
      origin.left = origin.node.scrollLeft;
      origin.maxTop = Math.max(0, origin.node.scrollHeight - origin.node.clientHeight);
    }
  };
  const onWidthChange = (): void => {
    if (!narrow.matches) {
      discardSettle();
      onEnd();
    }
  };
  const onBackground = (): void => { onEnd(); };
  const onVisibility = (): void => { if (document.visibilityState === "hidden") onEnd(); };
  activeCancelSettle = discardSettle;
  window.addEventListener?.("blur", onBackground);
  window.addEventListener?.("pagehide", onBackground);
  document.addEventListener("visibilitychange", onVisibility);
  narrow.addEventListener?.("change", onWidthChange);
  document.addEventListener(LAYOUT_SCROLL_START, onLayoutStart, { capture: true });
  document.addEventListener(LAYOUT_SCROLL_END, onLayoutEnd, { capture: true });
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  document.addEventListener("touchstart", onStart, { capture: true, passive: true });
  document.addEventListener("touchmove", onMove, { capture: true, passive: false });
  document.addEventListener("touchend", onEnd, { capture: true, passive: true });
  document.addEventListener("touchcancel", onEnd, { capture: true, passive: true });
  return () => {
    if (activeCancelSettle === discardSettle) activeCancelSettle = null;
    clearTouchOrigin();
    unlockScroll();
    clearPrewarm();
    discardSettle();
    window.removeEventListener?.("blur", onBackground);
    window.removeEventListener?.("pagehide", onBackground);
    document.removeEventListener("visibilitychange", onVisibility);
    narrow.removeEventListener?.("change", onWidthChange);
    document.removeEventListener(LAYOUT_SCROLL_START, onLayoutStart, { capture: true });
    document.removeEventListener(LAYOUT_SCROLL_END, onLayoutEnd, { capture: true });
    document.removeEventListener("scroll", onScroll, { capture: true });
    document.removeEventListener("touchstart", onStart, { capture: true });
    document.removeEventListener("touchmove", onMove, { capture: true });
    document.removeEventListener("touchend", onEnd, { capture: true });
    document.removeEventListener("touchcancel", onEnd, { capture: true });
  };
}

import { labelledAgent } from "../../../../packages/protocol/supported-agents.ts";
import type { GhosttyTerminal } from "./ghostty/terminal.ts";
import { HERDR_MOUSE_SCROLL_LINES } from "./wheelSteps.ts";

export interface TerminalWheelState {
  readonly speed: number;
  readonly omoQuestion: boolean;
}

interface WheelViewport {
  readonly drag: (event: WheelEvent) => boolean;
  readonly adopted: () => boolean;
  readonly mirrored: () => boolean;
  readonly readHistory?: () => boolean;
  readonly oneRow: (mouse: GhosttyTerminal["mouseTrackingMode"]) => boolean;
  readonly onAppWheel?: (delta: number) => void;
  readonly pan?: (event: WheelEvent) => boolean;
  readonly scroll: (lines: number) => void;
}

const forwarded = new WeakSet<Event>();
const gridPans = new WeakSet<WheelEvent>();
export const wheelPansGrid = (event: WheelEvent): boolean => gridPans.has(event);

export function forwardWheel(target: EventTarget, event: WheelEvent): void {
  const copy = new WheelEvent("wheel", event);
  if (event.isTrusted) forwarded.add(copy);
  target.dispatchEvent(copy);
}
const real = (event: WheelEvent): boolean => event.isTrusted || forwarded.has(event);

export function canPanTerminalGrid(view: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">, delta: number): boolean {
  // DOM heights round to integers; a fractional physical edge must still release history scrolling.
  return delta < 0 ? view.scrollTop > 1 : delta > 0 && view.scrollTop < view.scrollHeight - view.clientHeight - 1;
}

// These apps scroll one row per report when the wheel reaches them. Herdr's own history takes three.
export function oneRowWheel(agent: string | null, appScroll: boolean, alternate: boolean, mouse: GhosttyTerminal["mouseTrackingMode"]): boolean {
  return appScroll && alternate && mouse !== "none" && (agent === "codex" || agent === "claude" || labelledAgent(agent) === "pi");
}

/** herdr owns history; the input layer owns encoding mouse reports for applications that use them. */
export function attachTerminalWheel(term: Pick<GhosttyTerminal, "hasSelection" | "clearSelection" | "modes" | "attachCustomWheelEventHandler">, state: { readonly current: TerminalWheelState }, viewport: WheelViewport): void {
  term.attachCustomWheelEventHandler((event) => {
    if (viewport.drag(event)) return false;
    if (viewport.pan?.(event)) {
      gridPans.add(event);
      return false;
    }
    // Observers pan locally; an interactive mirror can scroll herdr through the API.
    const mirrored = viewport.mirrored();
    if (viewport.adopted() && !mirrored) return false;
    const reading = viewport.readHistory?.();
    if ((mirrored || reading) && event.deltaY === 0) return false;
    if (reading && (event.ctrlKey || event.shiftKey)) return false;
    if (term.hasSelection()) term.clearSelection();
    // OmO consumes wheel reports without acting while a question captures mouse input, so the
    // wheel moves herdr's history itself, as far as the reports below would: one three-line step
    // per event whatever its delta, repeated at the chosen speed for a real wheel only.
    if ((mirrored || reading || state.current.omoQuestion) && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault();
      if (event.deltaY !== 0) viewport.scroll(-Math.sign(event.deltaY) * HERDR_MOUSE_SCROLL_LINES * (real(event) ? state.current.speed : 1));
      return false;
    }
    // A program that does not report must not receive fallback arrow keys.
    const mouse = term.modes.mouseTrackingMode;
    if (mouse === "none") return false;
    if (!real(event) || event.ctrlKey) return undefined;
    return {
      speed: state.current.speed,
      maxReports: !event.altKey && viewport.oneRow(mouse) ? HERDR_MOUSE_SCROLL_LINES : 1,
      onReport: viewport.onAppWheel,
    };
  });
}

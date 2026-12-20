/** Class name of the compositor-only flash layer placed over copied terminal selection cells. */
export const COPY_PULSE_CLASS = "terminal-copy-pulse";

const playing = new WeakMap<Element, Animation>();

/** Cancels any running copy pulse overlay on `host` (e.g. when the user clears the selection). */
export function cancelPulseSelection(host: HTMLElement | null | undefined): void {
  if (!host) return;
  playing.get(host)?.cancel();
  playing.delete(host);
  for (const old of host.querySelectorAll(`.${COPY_PULSE_CLASS}`)) old.remove();
}

/**
 * Briefly flashes the currently painted `.xterm-selection` boxes so a copy is visibly confirmed
 * on both DOM and WebGL2 renderers without forcing a canvas redraw or layout.
 */
export function pulseSelection(host: HTMLElement | null | undefined): void {
  if (!host) return;
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const selection = host.querySelector<HTMLElement>(".xterm-selection");
  const screen = selection?.parentElement;
  if (!selection || !screen || selection.children.length === 0) return;

  playing.get(host)?.cancel();
  for (const old of screen.querySelectorAll(`:scope > .${COPY_PULSE_CLASS}`)) old.remove();

  const doc = host.ownerDocument;
  const layer = doc.createElement("div");
  layer.className = COPY_PULSE_CLASS;
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:6;";
  if (selection.style.transform) layer.style.transform = selection.style.transform;

  for (const child of Array.from(selection.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const { top, left, width, height, backgroundColor } = child.style;
    if (!width || !height) continue;
    const box = doc.createElement("div");
    box.style.cssText = `position:absolute;top:${top};left:${left};width:${width};height:${height};background:${backgroundColor || "var(--accent, rgb(80 140 255 / 35%))"};`;
    layer.appendChild(box);
  }
  if (layer.children.length === 0) return;

  screen.appendChild(layer);
  if (typeof layer.animate !== "function") {
    layer.remove();
    return;
  }
  const animation = layer.animate([{ opacity: 0.75 }, { opacity: 0 }], {
    duration: 220,
    easing: "ease-out",
    fill: "forwards",
  });
  playing.set(host, animation);
  const done = (): void => {
    layer.remove();
    if (playing.get(host) === animation) playing.delete(host);
  };
  animation.addEventListener("finish", done, { once: true });
  animation.addEventListener("cancel", done, { once: true });
}

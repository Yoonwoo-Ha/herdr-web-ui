import type { Page } from "playwright-core";

const SURFACES = "[role='alertdialog'], [role='dialog'], .row-menu, .row-sheet";

/**
 * Writes down, from here on, each press the page hears with what it met, and each dialog and menu that comes and goes.
 * A press that opened nothing leaves only a timeout otherwise, which does not say whether it missed, was taken away, or
 * opened something that closed again. The answer tells it all, for that failure's message.
 */
export async function pressWitness(page: Page): Promise<() => Promise<string>> {
  const notes = await page.evaluateHandle((surfaces) => {
    const heard: string[] = [];
    const named = (node: EventTarget | null): string => node instanceof Element
      ? `${node.tagName.toLowerCase()}.${(node.getAttribute("class") ?? "").split(" ", 2).join(".")}${node.closest("[aria-label]") ? ` in "${node.closest("[aria-label]")!.getAttribute("aria-label")}"` : ""}` : "nothing";
    const note = (what: string): void => { if (heard.length < 60) heard.push(`${Math.round(performance.now())} ${what}`); };
    for (const type of ["pointerdown", "pointerup", "pointercancel", "contextmenu", "click", "popstate"])
      window.addEventListener(type, (event) => note(`${type} on ${named(event.target)}${event instanceof MouseEvent ? ` at ${Math.round(event.clientX)},${Math.round(event.clientY)}` : ""}`), true);
    const observer = new MutationObserver((changes) => {
      for (const { addedNodes, removedNodes } of changes) for (const [what, nodes] of [["opened", addedNodes], ["closed", removedNodes]] as const) for (const node of nodes) {
        if (!(node instanceof Element)) continue;
        const surface = node.matches(surfaces) ? node : node.querySelector(surfaces);
        if (surface) note(`${what} ${named(surface)}`);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return { heard, up: () => [...document.querySelectorAll(surfaces)].map((node) => `${named(node)}${node.closest("[aria-hidden='true'], [inert]") ? " (hidden from the reader)" : ""}`) };
  }, SURFACES);
  return () => notes.evaluate(({ heard, up }) => `the page heard: ${JSON.stringify(heard)}; up now, at ${Math.round(performance.now())}: ${JSON.stringify(up())}`)
    .catch((cause: unknown) => `the page did not say what it heard: ${String(cause)}`);
}

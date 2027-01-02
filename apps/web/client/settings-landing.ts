/**
 * Leads to the group of a page of the settings that a link or a search names, `at` its name or its number, and gives it the keyboard; some
 * come only once the PC has answered. Whoever does something meanwhile, wherever that is, has gone on: nothing is taken from them.
 * `over` is told once it needs no leading there any more. What it answers ends it.
 */
export function landAt(box: HTMLElement, at: number | string, over: () => void): () => void {
  const heard = new AbortController(), { signal } = heard;
  let section: HTMLElement | null | undefined;
  const reach = (): void => {
    const isFirst = !section;
    if (!section?.isConnected) section = typeof at === "string" ? box.querySelector<HTMLElement>(`[data-group="${CSS.escape(at)}"]`) : box.querySelectorAll("section")[at];
    if (!section) return;
    for (let fold = section.closest("details"); fold; fold = fold.parentElement!.closest("details")) fold.open = true;
    section.scrollIntoView({ block: "start" });
    if (!isFirst) return;
    over();
    // the link that led here is gone, for which the dialog takes the keyboard itself in the next frame
    requestAnimationFrame(() => { if (!signal.aborted) section?.focus({ preventScroll: true }); });
  };
  reach();
  // what comes later above it or below moves it, until somebody begins to do something
  const late = new MutationObserver(reach), end = (): void => { late.disconnect(); heard.abort(); }, stop = (): void => { end(); over(); };
  late.observe(box, { childList: true, subtree: true });
  box.addEventListener("wheel", stop, { passive: true, signal });
  // also in the search or the list of the pages, from where it would take the keyboard; and before all others, for the very press that led here may still be on its way
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, stop, { capture: true, passive: true, signal });
  return end;
}

const view = window.visualViewport;
/** So far a finger goes down before it reads back, and so much of the window a keyboard takes at least. */
const PULL = 32, LEAST_PX = 120;
const field = (): HTMLElement | null => { const { activeElement: at } = document; return at instanceof HTMLElement && at.matches("input, textarea, [contenteditable]") ? at : null; };
/** How tall the window is without a keyboard, by its width. */
const whole = new Map<number, number>();
const see = (): void => {
  // of one that was turned with the keyboard up nobody knows it yet
  if (view && view.scale <= 1.01 && (whole.has(innerWidth) || !field())) whole.set(innerWidth, Math.max(whole.get(innerWidth) ?? 0, view.height));
};
view?.addEventListener("resize", see);
see();

/** The field a phone's keyboard is up for. One that is written in with a keyboard of its own keeps the focus. */
const typed = (): HTMLElement | null => { see(); return view && (whole.get(innerWidth) ?? Infinity) - view.height > LEAST_PX ? field() : null; };
const marks = (): boolean => getSelection()?.isCollapsed === false;

/** A finger that reads back in `chat`, or taps on its words, puts the phone's keyboard away, as an iPhone's has no key for that. What was written stays. */
export function putsKeyboardAway(chat: HTMLElement): () => void {
  const over = new AbortController(), { signal } = over;
  let from: Touch | undefined;
  chat.addEventListener("touchstart", ({ touches, target }) => { from = touches.length === 1 && !marks() && !(target as Element).closest("input, textarea") ? touches[0] : undefined; }, { signal, passive: true });
  chat.addEventListener("touchmove", ({ touches: [now] }) => {
    if (!from || !now) return;
    const down = now.clientY - from.clientY;
    // a finger that rested first marks something
    if (marks()) from = undefined;
    else if (down >= PULL && down > Math.abs(now.clientX - from.clientX)) { from = undefined; typed()?.blur(); }
  }, { signal, passive: true });
  chat.addEventListener("click", ({ target }) => { if (!marks() && !(target as Element).closest("a, button, input, textarea, select, summary, label, [role=button]")) typed()?.blur(); }, { signal });
  return () => over.abort();
}

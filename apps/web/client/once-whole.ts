/** So long after its Enter such a keyboard ends the syllable, or that Enter is given up; Gboard takes some 15 ms. */
const WHOLE_MS = 300;
/** The one Enter of the page that waits for its syllable. */
let waits: AbortController | null = null;
/**
 * The Korean keyboard of an Android phone gives Enter to the page with a syllable still open, and ends that right behind it. What
 * empties the field before then finds the syllable in it once more. So the key comes again once the word stands there whole, and
 * only if nothing else was done by then. Whether this is such a key. An Enter that takes a Japanese or Chinese candidate comes there without its name.
 */
export function onceWhole({ isComposing, keyCode, key, target: field, repeat, ctrlKey, metaKey, shiftKey, altKey }: KeyboardEvent): boolean {
  if (key !== "Enter" || !isComposing || keyCode !== 13 || !navigator.userAgent.includes("Android") || !(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)) return false;
  const { value, selectionEnd } = field;
  if (!/\p{Script=Hangul}$/u.test(value.slice(0, selectionEnd ?? value.length))) return false;
  if (repeat || waits) return true;
  const over = waits = new AbortController(), how = { signal: over.signal, capture: true };
  const drop = (): void => { clearTimeout(late); over.abort(); waits = null; }, late = setTimeout(drop, WHOLE_MS);
  for (const other of ["compositionstart", "blur", "pointerdown", "click"]) window.addEventListener(other, drop, how);
  // the end of the syllable comes with a key that has no name
  window.addEventListener("keydown", (next) => { if (next.keyCode !== 229 && !(next.key === "Enter" && next.isComposing)) drop(); }, how);
  window.addEventListener("compositionend", ({ target }) => {
    // behind what the page does with the last letters
    if (target === field) setTimeout(() => {
      if (over.signal.aborted) return;
      drop();
      // with other words in it, or none, it is not what they sent
      if (field.value === value) field.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, keyCode, bubbles: true, cancelable: true, ctrlKey, metaKey, shiftKey, altKey }));
    });
  }, how);
  return true;
}

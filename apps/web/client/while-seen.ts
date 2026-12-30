/** Does `act` each minute while the page may be seen, and as soon as somebody comes back to it after longer: for what changes elsewhere, of which nobody tells this page. Gives back what ends it. */
export function whileSeen(act: () => void, ms = 60_000): () => void {
  let at = Date.now(), timer: ReturnType<typeof setTimeout> | undefined;
  const look = (): void => {
    clearTimeout(timer);
    if (document.hidden) return;
    if (Date.now() - at >= ms) { at = Date.now(); act(); }
    timer = setTimeout(look, at + ms - Date.now());
  };
  look();
  document.addEventListener("visibilitychange", look);
  return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", look); };
}

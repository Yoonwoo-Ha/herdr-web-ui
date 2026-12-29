/** The clipboard is there only on a page with HTTPS; elsewhere the browser copies a hidden field, and is given the text as it does: a field with all of it is laid out first, which holds the page for seconds where that is long. */
export async function copy(text: string): Promise<boolean> {
  let types = false;
  const typed = (): void => { types = true; };
  // the keyboard of a phone may put words in without a key
  for (const press of ["keydown", "beforeinput"]) addEventListener(press, typed, true);
  try { await navigator.clipboard.writeText(text); return true; } catch { /* the other way */ } finally { for (const press of ["keydown", "beforeinput"]) removeEventListener(press, typed, true); }
  // the refusal came late, and somebody types by now: the keyboard is not taken from them
  if (types) return false;
  const at = document.activeElement;
  let isGiven = false;
  const gives = (event: ClipboardEvent): void => { if (!event.clipboardData) return; event.clipboardData.setData("text/plain", text); event.preventDefault(); isGiven = true; };
  const field = Object.assign(document.createElement("textarea"), { value: " ", readOnly: true });
  field.style.cssText = "position:fixed;opacity:0";
  document.body.append(field);
  field.focus({ preventScroll: true });
  field.select();
  addEventListener("copy", gives, true);
  try { return document.execCommand("copy") && isGiven; } finally { removeEventListener("copy", gives, true); field.remove(); if (at instanceof HTMLElement) at.focus({ preventScroll: true }); }
}

/** For a press after which nothing shows that it was copied, as one in a menu: a line says so, or that it was not. */
export async function copyTold(text: string, what: "link" | "path" | "text"): Promise<void> {
  const done = await copy(text);
  (await import("./copied.ts").catch(() => null))?.tell(done ? what : "not");
}

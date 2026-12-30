/**
 * The scripts that have the text of a field replaced (apps/host/services/browser/agent-does.ts, `clear`), as those of page-scripts.ts: each is
 * known by its name to an extension too, which has them by bridge.ts.
 */
import * as z from "zod/mini";
import type { FIELD_NOT_REPLACED } from "../protocol/browser-panel.ts";
import { AT_ELEMENT, REACHES, refWords, script, words } from "./page-scripts.ts";

/** Keeps an element that was reached by its node for the first step of `replaceFieldScript` with that `id`. */
export const keepFieldScript = script("keep-field", z.tuple([refWords]), (id) => `function () { globalThis.__ovisNamed = { id: ${JSON.stringify(id)}, element: this }; return null; }`);

/** The steps of `replaceFieldScript`: before the click, after it, and once the first of the text was sent. */
const STEPS = ["looks", "marks", "took"] as const;
/** What is told of the field there: why its text cannot be replaced or it cannot be clicked, or its facts, at first with where to click. */
export type ReplaceField = { readonly error: Exclude<keyof typeof FIELD_NOT_REPLACED, "old"> | "stale" | "not_found" | "hidden" | "covered"; readonly facts?: object } | { readonly x?: number; readonly y?: number; readonly facts: object; /** the keyboard is elsewhere since */ readonly left?: boolean };
/** So long a page has to draw once, by when it has heard what is marked or written, and an editor to write by itself what it was sent. */
const DRAWS_MS = 100, WRITES_MS = 500, /** and one that is not asked for again is kept no longer */ KEEPS_MS = 15_000;
/**
 * Has the text of a field replaced: of the one that a selector or a ref names, else of what has the keyboard. Nothing of what is written there is told.
 * - `looks`: whether it is such a field, and where it is clicked. It is kept by that `id`: later the selector may name another one.
 * - `marks`: all that this very one has, for the text that comes next, where it has the keyboard itself. Of an editor that is a part of a larger one alone
 *   that part is: the shortcut for it would mark the whole, a list that takes several would choose each of them, and a page may keep that from being done
 *   while nobody hears of it. The page has a turn to do something about it, and then all is looked at once more.
 * - `took`: whether the page has let the text in, and leaves it there. The browser says nothing of one that did not, and what stands there still is not to be sent.
 */
export const replaceFieldScript = script("replace-field", z.tuple([z.nullable(words), z.nullable(refWords), refWords, refWords, refWords, z.enum(STEPS)]), (selector, ref, snapshotId, documentId, id, step) => `(async () => {
  ${REACHES}
  const selector = ${JSON.stringify(selector)}, ref = ${JSON.stringify(ref)}, id = ${JSON.stringify(id)}, step = ${JSON.stringify(step)};
  const focused = () => {
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    return at;
  };
  const isWritten = (element) => element.localName === "textarea" || (element.localName === "input" && /^(?:text|search|url|tel|email|password|number)$/.test(element.type));
  // what somebody writes in there Chrome takes for a part of the editor, which would go without a word. A box to tick is a part of its text, as in a list of tasks
  const holdsOther = (within) => (!!within.shadowRoot && holdsOther(within.shadowRoot)) || [...within.querySelectorAll("*")].some((one) => one.isContentEditable && one.hasAttribute("contenteditable")
    || one.matches("iframe, frame, object, embed, textarea, select, input:not([type=hidden], [type=checkbox], [type=radio], [type=button], [type=submit], [type=reset], [type=image])")
    || (!!one.shadowRoot && holdsOther(one.shadowRoot)));
  const refused = (element) => {
    if (/^(?:iframe|frame|object|embed)$/.test(element.localName)) return "frame";
    if (isWritten(element)) return element.matches(":disabled") ? "unsupported" : null;
    // each of these is one of its own in an editor too
    if (!element.isContentEditable || /^(?:input|select|button|option|optgroup)$/.test(element.localName)) return "unsupported";
    return holdsOther(element) ? "nested" : null;
  };
  const kept = globalThis.__ovisReplaces;
  if (step === "looks") {
    kept?.ends();
    delete globalThis.__ovisReplaces;
    const byNode = globalThis.__ovisNamed;
    delete globalThis.__ovisNamed;
    const isNamed = selector !== null || ref !== null;
    let target = null;
    if (selector !== null) { try { target = named(selector); } catch {} }
    else if (ref === "@tree") target = byNode?.id === id ? byNode.element : null;
    else if (ref !== null) {
      const state = globalThis.__ovisBrowserRefs;
      if (!state || state.document !== ${JSON.stringify(documentId)} || (${JSON.stringify(snapshotId)} !== "" && state.snapshot !== ${JSON.stringify(snapshotId)})) return { error: "stale" };
      target = state.elements.get(ref) ?? null;
    } else target = focused();
    if (!isNamed && (!target || (target === document.body && !target.isContentEditable))) return { error: "nothing" };
    if (!target?.isConnected) return { error: "not_found" };
    const element = target.localName === "label" ? target.control ?? target : target, error = refused(element);
    if (error) return { error, facts: factsOf(target) };
    globalThis.__ovisReplaces = { id, element, ends: () => {} };
    if (!isNamed) return { facts: factsOf(element) };
    const found = await (async () => { const element = target; ${AT_ELEMENT} })();
    if (found.error) return found;
    const top = target.getRootNode().elementFromPoint(found.x, found.y);
    // a box to tick in the middle of an editor would hear the click
    const control = isWritten(element) ? null : top.closest("a[href], button, input, summary, label");
    return control && control !== target && target.contains(control) ? { error: "covered", facts: found.facts } : found;
  }
  if (kept?.id !== id) return { error: step === "took" ? "untaken" : "elsewhere" };
  const { element } = kept;
  // one that nobody sees may not be drawn for long
  const drawn = () => new Promise((resolve) => {
    setTimeout(resolve, ${DRAWS_MS});
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
  if (step === "took") {
    // a page may put back what it had, and an editor write by itself what it was sent, a moment later
    await drawn();
    for (let left = ${WRITES_MS}; !kept.isTaken() && left > 0; left -= 20) await new Promise((resolve) => { setTimeout(resolve, 20); });
    kept.ends();
    // another one may have begun meanwhile
    if (globalThis.__ovisReplaces === kept) delete globalThis.__ovisReplaces;
    // no name: what is no editor any more would be called by what is written in it
    if (kept.isCut()) return { error: "cut" };
    return kept.isTaken() ? { facts: { secret: isSecret(element) || undefined }, left: !kept.has() } : { error: "untaken" };
  }
  const written = isWritten(element), root = element.getRootNode(), marked = () => (root.getSelection ? root : document).getSelection();
  const has = () => { const at = focused(); return element.isConnected && (at === element || (!written && !!at?.isContentEditable && at.contains(element))); };
  const stands = () => {
    if (!has()) return "elsewhere";
    // some are let go of only as they get the keyboard, so this is not asked before the click
    return written !== isWritten(element) ? "unsupported" : refused(element) ?? (written && element.readOnly ? "readonly" : null);
  };
  const before = stands();
  if (before) return { error: before };
  let whole = "";
  if (written) {
    element.select();
    whole = String(marked());
  } else {
    const all = document.createRange(), marks = marked();
    all.selectNodeContents(element);
    marks.removeAllRanges();
    marks.addRange(all);
  }
  const isMarked = () => {
    if (written) {
      // some kinds do not say where their marks are, and show something else than they have: it is what was marked at first, then
      if (element.selectionStart === null) return String(marked()) === whole && (whole !== "" || (element.value === "" && !element.validity.badInput));
      return element.selectionStart === 0 && element.selectionEnd === element.value.length;
    }
    const marks = marked();
    if (!marks?.rangeCount) return false;
    const range = marks.getRangeAt(0);
    if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) return false;
    // an editor may move the marks to the text itself, past spaces that show nothing
    const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const left = !range.intersectsNode(node) ? node.data : (node === range.startContainer ? node.data.slice(0, range.startOffset) : "") + (node === range.endContainer ? node.data.slice(range.endOffset) : "");
      if (left !== "" && (/[^ \\t\\r\\n]/.test(left) || /^(?:pre|break)/.test(getComputedStyle(node.parentElement).whiteSpace))) return false;
    }
    const left = [...element.querySelectorAll("br, img, svg, video, audio, canvas, hr, table, iframe, object, embed, input, button, [contenteditable=false]")].filter((one) => !range.intersectsNode(one));
    // and past the one break that ends the last line with something in it, which shows nothing either
    const ends = (one) => one.localName === "br" && !one.nextSibling && !!one.previousSibling?.textContent && range.comparePoint(one, 0) > 0;
    return left.length === 0 || (left.length === 1 && ends(left[0]));
  };
  // a page hears of what is marked as it is drawn next
  await drawn();
  const after = stands() ?? (isMarked() ? null : "unmarked");
  if (after) return { error: after };
  // An editor may make anew the part of it that is written in. Then the text itself has to stand in all of the one that has the keyboard, once more than before: something else there may have changed
  const host = written ? element : focused(), plain = (text) => text.replace(/\\r\\n?/g, "\\n").replace(/\\xa0/g, " ");
  // spaces count, but not the break that an editor ends with
  const own = () => written ? element.value : plain(element.innerText).replace(/\\n+$/, "");
  const flat = (text) => text.replace(/\\n+/g, "\\n").replace(/^\\n|\\n$/g, "");
  const around = () => plain(host.innerText).replace(/[ \\t]*\\n\\s*/g, "\\n"), times = (text) => { const sought = text.replace(/[ \\t]*\\n\\s*/g, "\\n").trim(); return sought === "" ? 0 : around().split(sought).length - 1; };
  let had = own(), wanted, stood = 0;
  // what has changed before the text came says nothing of it
  const comes = (event) => {
    const { data } = event, there = event.composedPath().includes(host);
    had = own();
    wanted = typeof data === "string" ? plain(data) : undefined;
    stood = written || wanted === undefined ? 0 : times(wanted);
    // the page may have marked something else since, or have the keyboard elsewhere: the text would go in beside what is there, or into another field. No one is to write it then, an editor neither
    if (!there || stands() || !isMarked()) { event.preventDefault(); event.stopImmediatePropagation(); }
  };
  addEventListener("beforeinput", comes, { capture: true, once: true });
  // a person who has taken the page over writes where they like: what an agent sends is no key
  const others = ["pointerdown", "keydown"], ends = () => kept.ends();
  for (const type of others) addEventListener(type, ends, true);
  kept.has = () => host.isConnected && focused() === host;
  kept.isTaken = () => {
    if (written || element.isConnected) {
      const now = own();
      // an editor with a caret of its own may have put the text beside what it had, in the middle of that, or in a paragraph of its own. A field may draw something around any text
      const stays = () => now === had + wanted || now === wanted + had || (!written && flat(now.replace(wanted, "")) === flat(had));
      return now === wanted || (now !== had && (!had || !wanted || !stays()));
    }
    return host.isConnected && wanted !== undefined && times(wanted) >= Math.max(1, stood + (had === wanted ? 0 : 1));
  };
  // a field that takes so many letters keeps the first of them
  kept.isCut = () => {
    const now = own(), sought = (wanted ?? "").trimEnd();
    if (!element.isConnected || now === had) return false;
    return (written && element.maxLength >= 0 && (wanted ?? "").length > element.maxLength) || (now.length < sought.length && sought.startsWith(now));
  };
  // whoever began this may never come back for it
  const late = setTimeout(() => {
    kept.ends();
    if (globalThis.__ovisReplaces === kept) delete globalThis.__ovisReplaces;
  }, ${KEEPS_MS});
  kept.ends = () => {
    clearTimeout(late);
    removeEventListener("beforeinput", comes, true);
    for (const type of others) removeEventListener(type, ends, true);
  };
  return { facts: factsOf(element) };
})()`);

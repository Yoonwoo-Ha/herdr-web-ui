import { sourceOf } from "./formula.ts";

/**
 * A formula is copied as it was written, `$a^2$`: KaTeX draws each sign apart. What stands around it is copied as the
 * browser would, with its lines, and the cells of a table with tabs between them. Without a formula the browser does it all.
 */
document.addEventListener("copy", (event) => {
  const selection = getSelection(), marked = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : null;
  if (!marked || !event.clipboardData || event.defaultPrevented) return;
  const formula = (at: Node): Element | null => { const one = (at instanceof Element ? at : at.parentElement)?.closest(".katex"); return one?.closest(".katex-display") ?? one ?? null; };
  // half a formula is none
  const [first, last] = [formula(marked.startContainer), formula(marked.endContainer)];
  if (first) marked.setStartBefore(first);
  if (last) marked.setEndAfter(last);
  const around = marked.commonAncestorContainer, inside = around instanceof Element ? around : around.parentElement!, copied = document.createElement("div");
  copied.append(marked.cloneContents());
  if (!copied.querySelector(".katex")) return;
  for (const one of copied.querySelectorAll(".katex")) {
    const written = document.createElement("span");
    written.textContent = sourceOf(one.querySelector("annotation")?.textContent ?? "", one.closest(".katex-display") !== null);
    // its lines and blanks count, whatever stands around it
    written.style.whiteSpace = "pre-wrap";
    one.replaceWith(written);
  }
  // only what is laid out has lines. It stands where it was, for its look, and nobody sees it
  copied.style.cssText = "position:fixed;top:0;left:-300vw;width:200vw";
  // a message out of sight is not laid out, and has no words then
  for (const row of copied.querySelectorAll<HTMLElement>(".row, .part")) row.style.contentVisibility = "visible";
  (inside.closest(".says, article") ?? document.body).append(copied);
  try {
    for (const one of copied.querySelectorAll("*")) {
      const { userSelect, webkitUserSelect, position } = getComputedStyle(one);
      // the small sign of a link or a file has no words, and Chrome writes a line for it
      if ((userSelect || webkitUserSelect) === "none" || (position === "absolute" && !one.textContent)) one.remove();
    }
    const text = copied.innerText;
    // the browser's own copy is better than none
    if (!text.trim()) return;
    event.clipboardData.setData("text/plain", text);
    event.clipboardData.setData("text/html", copied.innerHTML);
    event.preventDefault();
  } finally { copied.remove(); }
});

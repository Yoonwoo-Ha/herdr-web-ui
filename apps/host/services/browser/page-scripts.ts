/**
 * Scripts an agent's control runs inside the page (browser-control.ts), as source text: the host is typed without the
 * DOM, and these see nothing of the host. Each is one expression for the DevTools Protocol's Runtime.evaluate, with
 * its arguments as JSON, and answers JSON. scripts/browser-control-live.ts runs them in a real Chrome.
 */
import { MAX_SELECTOR } from "../../../../packages/protocol/browser-control.ts";

const HELPERS = String.raw`
  // an ID that would make a selector longer than an action takes is passed over for the element's place
  const unique = (id) => ("#" + CSS.escape(id)).length <= 200 && document.querySelectorAll("#" + CSS.escape(id)).length === 1;
  const selectorOf = (element) => {
    if (element.id !== "" && unique(element.id)) return "#" + CSS.escape(element.id);
    const parts = [];
    for (let node = element; node !== null && node !== document.documentElement; node = node.parentElement) {
      if (node.id !== "" && unique(node.id)) { parts.unshift("#" + CSS.escape(node.id)); break; }
      let index = 1;
      for (let sibling = node.previousElementSibling; sibling !== null; sibling = sibling.previousElementSibling) if (sibling.tagName === node.tagName) index += 1;
      parts.unshift(node.tagName.toLowerCase() + ":nth-of-type(" + index + ")");
    }
    return parts.join(" > ");
  };
  const nameOf = (element) => {
    const button = element.type === "submit" || element.type === "button";
    const said = element.getAttribute("aria-label") ?? (element.labels && element.labels[0] ? element.labels[0].innerText : null)
      ?? (element.innerText || element.placeholder || (button ? element.value : "") || element.getAttribute("title") || element.getAttribute("alt") || "");
    return said.replace(/\s+/g, " ").trim().slice(0, 80);
  };
`;

const QUERY = "a[href], button, input:not([type=hidden]), textarea, select, summary, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], [contenteditable=''], [contenteditable=true]";

/** The page's text and the elements that can be clicked or typed into, under `selector` or the whole body. */
export const readPageScript = (selector: string | null, maxText: number, maxElements: number): string => `(() => {
  ${HELPERS}
  let root;
  try { root = ${JSON.stringify(selector)} === null ? document.body : document.querySelector(${JSON.stringify(selector)}); } catch { root = null; }
  if (root === null) return { error: "not_found" };
  const text = root.innerText ?? "";
  const shown = (element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const elements = [...root.querySelectorAll(${JSON.stringify(QUERY)})].filter(shown).map((element) => [element, selectorOf(element)])
    .filter(([, selector]) => selector.length <= ${MAX_SELECTOR}).slice(0, ${maxElements}).map(([element, selector]) => {
    const found = { selector, tag: element.tagName.toLowerCase(), name: nameOf(element) };
    const role = element.getAttribute("role"), type = element.getAttribute("type");
    if (role !== null) found.role = role;
    if (type !== null) found.type = type;
    if (element.getAttribute("href") !== null) found.href = element.href;
    return found;
  });
  return { url: location.href, title: document.title, text: text.slice(0, ${maxText}), cut: text.length > ${maxText}, elements };
})()`;

/** Where to click the element `selector` names: its centre, once scrolled into view, unless it is hidden or covered. */
export const findElementScript = (selector: string): string => `(() => {
  ${HELPERS}
  let element;
  try { element = document.querySelector(${JSON.stringify(selector)}); } catch { return { error: "not_found" }; }
  if (element === null) return { error: "not_found" };
  element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const box = element.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return { error: "hidden" };
  const x = Math.min(Math.max(box.left + box.width / 2, 0), innerWidth - 1);
  const y = Math.min(Math.max(box.top + box.height / 2, 0), innerHeight - 1);
  const top = document.elementFromPoint(x, y);
  if (top === null || (top !== element && !element.contains(top))) return { error: "covered" };
  return { x, y, name: nameOf(element) };
})()`;

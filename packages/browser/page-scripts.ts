/**
 * Scripts that run inside the page, for an agent's control of it (browser-control.ts) and for a person who has it
 * (next-pages.ts), as source text: the host is typed without the DOM, and these see nothing of the host. Each is one
 * expression for the DevTools Protocol's Runtime.evaluate, with its arguments as JSON, and answers JSON.
 * scripts/browser-control-live.ts and scripts/browser-page-live.ts run them in a real Chrome.
 */
import * as z from "zod/mini";
import { MAX_SELECTOR } from "../protocol/browser-control.ts";

/** Those that keep something there, or are asked in a frame, have a world of their own beside the page's, which sees nothing of it. They keep it under the same name. */
export const WORLD = "ovis";

/** What a script is called, and what it was given. */
interface Called { readonly script: string; readonly given: readonly unknown[] }
class Text extends String { constructor(text: string, readonly called: Called) { super(text); } }
/** One of the scripts here. For Chrome, and for whoever reads it, it is its text; the gate of the person's own Chrome (gate.ts) lets no other text through. */
export type Script = Text;
export const isScript = (given: unknown): given is Script => given instanceof Text;

const KNOWN = new Map<string, (given: unknown) => Script | undefined>();
/** The one of that name, where it takes what it is `given`: an extension of Ovis's own has its text from here, and never from a server. */
export const scriptOf = (name: string, given: unknown): Script | undefined => KNOWN.get(name)?.(given);
function script<Given extends readonly unknown[]>(name: string, takes: z.ZodMiniType<Given>, text: (...given: Given) => string): (...given: Given) => Script {
  const writes = (...given: Given): Script => new Text(text(...given), { script: name, given });
  KNOWN.set(name, (given) => {
    const its = takes.safeParse(given);
    return its.success ? writes(...its.data) : undefined;
  });
  return writes;
}
const same = (name: string, text: string): Script => script(name, z.tuple([]), () => text)();
/** What stands in a text as it is may be nothing but a number. */
/** So long a part of a file may be, as base64. */
const MOST_PART = 400_000;
const words = z.string().check(z.maxLength(MAX_SELECTOR)), refWords = z.string().check(z.maxLength(200)), count = z.int().check(z.gte(0)), point = z.number();

/** The address and the title of the page. */
export const whereScript = same("where", "[location.href, document.title]");
/** Answered once the page runs what it is given again. */
export const nothingScript = same("nothing", "0");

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
      ?? (element.innerText || element.placeholder || (button ? element.value : "") || (element.localName === "svg" && element.querySelector("title")?.textContent) || element.getAttribute("title") || element.getAttribute("alt")
        || (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => (id && document.getElementById(id)?.textContent) || "").join(" "));
    return said.replace(/\s+/g, " ").trim().slice(0, 80);
  };
`;

/** What whoever is shown an act of the agent is told of the element that it is about. */
const FACTS = String.raw`
  // as nameOf has it, but for what is written in a field
  const labelOf = (element) => {
    if (!element.isContentEditable && !element.matches("input:not([type=submit], [type=button]), textarea, select")) return nameOf(element);
    const said = element.getAttribute("aria-label") ?? (element.labels && element.labels[0] ? element.labels[0].innerText : null) ?? (element.placeholder || element.getAttribute("title") || "");
    return said.replace(/\s+/g, " ").trim().slice(0, 80);
  };
  // for a password, a code or a card, by whatever the page says of the field: rather one too many
  const SECRET = /passw|passphrase|one-?time|\botp|\bcvc|\bcvv|\bcsc\b|(?:^|[^a-z])pin(?:$|[^a-z])|\bcc-|card[\s_-]*n(?:o|um)|code(?:$|[^a-z])|코드|인증|비밀\s*번호|카드\s*번호|コード|認証|暗証番号|カード番号|パスワード|验证码|驗證碼|校验码|密码|密碼|卡号|卡號/i;
  const isSecret = (element) => {
    // what stands in a frame cannot be asked
    if (/^i?frame$/.test(element.localName)) return true;
    const field = element.localName === "label" ? element.control ?? element : element;
    if (!field.isContentEditable && !field.matches("input, textarea")) return false;
    if (field.type === "password" || (getComputedStyle(field).webkitTextSecurity ?? "none") !== "none") return true;
    return SECRET.test([...["name", "id", "autocomplete", "placeholder", "aria-label", "title"].map((name) => field.getAttribute(name) ?? ""), ...[...field.labels ?? []].map((label) => label.innerText)].join("\n"));
  };
  // what of it is in view, in parts of that
  const placeOf = (element) => {
    const box = element.getBoundingClientRect(), x = Math.max(0, box.left), y = Math.max(0, box.top), width = Math.min(innerWidth, box.right) - x, height = Math.min(innerHeight, box.bottom) - y;
    return width > 0 && height > 0 ? { x: x / innerWidth, y: y / innerHeight, width: width / innerWidth, height: height / innerHeight } : undefined;
  };
  const factsOf = (element) => ({ box: placeOf(element), name: labelOf(element) || undefined, secret: isSecret(element) || undefined });
`;

/** So many boxes of what is in view are told of a whole page, looked for among so many elements. */
const MOST_SEEN = 8, MOST_WALKED = 3_000;

/**
 * What is a control by what it is, or by the role that the page gives it, in the order in which they are told of where there are too
 * many: a long list that is open takes the place of no button. One that only holds others, as a listbox does, is none.
 */
const CONTROLS = [
  "a[href], button, input:not([type=hidden]), textarea, select, summary, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], [contenteditable=''], [contenteditable=true]",
  "[role=radio], [role=switch], [role=combobox], [role=menuitemcheckbox], [role=menuitemradio], [role=searchbox], [role=textbox], [role=spinbutton], [role=slider]",
  "[role=option]",
];

/** So many elements are asked whether they may be controls that the page does not call so. */
const MOST_ASKED = 20_000;
/**
 * `hintsBeside` the controls: what can be clicked by no more than a sign of it, as a span with the hand of the mouse. The hand is
 * handed down to all that stands in such an element, so only the outermost has it of its own. What holds another control is left
 * out, as a card around its link: a click on its middle may press that one.
 */
const HINTS = String.raw`
  const hintsBeside = (controls) => {
    const known = new Set(controls), around = new Set(), hints = [];
    const surround = (element) => { for (let at = element.parentElement; at !== null && !around.has(at); at = at.parentElement) around.add(at); };
    controls.forEach(surround);
    const LIST = "ul, ol, menu, table, thead, tbody", hand = (style) => /pointer$/.test(style.cursor), scrolls = (style) => /auto|scroll/.test(style.overflowX + style.overflowY);
    const signed = (element, style) => element.matches("a:not([href]), [onclick], [role=treeitem]")
      || (element.matches("[tabindex]:not([tabindex^='-']):is(:not([role]), [role=gridcell], [role=listbox])") && !scrolls(style));
    // each with whether the hand that it has is that of what it stands in; the next one is the last
    const next = [], into = (element, handed) => { for (let at = element.children.length - 1; at >= 0; at -= 1) next.push([element.children[at], handed]); };
    into(root, hand(getComputedStyle(root)) && !root.matches(LIST));
    for (let left = ${MOST_ASKED}; next.length > 0 && left > 0; left -= 1) {
      const [element, handed] = next.pop();
      if (known.has(element)) continue;
      const style = getComputedStyle(element);
      if (style.display === "none") continue;
      const has = hand(style), list = element.matches(LIST), its = has && !handed && !list && drawn(element);
      const may = its || (!list && signed(element, style) && drawn(element)), named = may && nameOf(element) !== "";
      // what has no name leaves the hand to a picture in it that has one; and what a picture is drawn of is no control
      if (element.localName !== "svg") into(element, has && (handed || (its && named)));
      // a label is told of by its field, where that can be seen
      if (named && !around.has(element) && !known.has(element.control)) hints.push(element);
    }
    hints.forEach(surround);
    return hints.filter((element) => !around.has(element));
  };
`;

/**
 * The page's text and the elements that can be clicked or typed into, under `selector` or the whole body. Its `facts` are for
 * whoever is shown that, and no agent's: where that element is, or of the whole page a few boxes of what is in view.
 */
export const readPageScript = script("read", z.tuple([z.nullable(words), count, count]), (selector, maxText, maxElements) => `(() => {
  ${HELPERS}
  ${FACTS}
  let root;
  try { root = ${JSON.stringify(selector)} === null ? document.body : document.querySelector(${JSON.stringify(selector)}); } catch { root = null; }
  if (root === null) return { error: "not_found" };
  const text = root.innerText ?? "";
  const shown = (element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  // a page may draw a field of its own over a transparent one, which hears the click; what else is transparent is not there for now
  const drawn = (element) => shown(element) && element.checkVisibility({ opacityProperty: true });
  ${HINTS}
  const controls = [...root.querySelectorAll(${JSON.stringify(CONTROLS.join(", "))})].filter((element) => element.matches(${JSON.stringify(CONTROLS[0])}) ? shown(element) : drawn(element)), told = [];
  const tell = (some) => {
    for (const element of some) {
      if (told.length >= ${maxElements}) return;
      const selector = selectorOf(element);
      if (selector.length <= ${MAX_SELECTOR}) told.push([element, selector]);
    }
  };
  const ranks = ${JSON.stringify(CONTROLS)}, ranked = ranks.map(() => []);
  for (const element of controls) ranked[ranks.findIndex((rank) => element.matches(rank))].push(element);
  ranked.forEach(tell);
  // a hint takes the place of no control
  if (told.length < ${maxElements}) tell(hintsBeside(controls));
  const elements = told.sort(([one], [other]) => one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1).map(([element, selector]) => {
    const found = { selector, tag: element.tagName.toLowerCase(), name: nameOf(element) };
    const role = element.getAttribute("role"), type = element.getAttribute("type");
    if (role !== null) found.role = role;
    if (type !== null) found.type = type;
    if (element.getAttribute("href") !== null) found.href = element.href;
    return found;
  });
  const seen = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  if (root === document.body) for (let at = walk.nextNode(), left = ${MOST_WALKED}; at && seen.length < ${MOST_SEEN} && left > 0; at = walk.nextNode(), left -= 1) {
    if (!at.matches("h1, h2, h3, h4, p, li, td, label, a, button, input, textarea, select") || seen.some(([one]) => one.contains(at)) || !shown(at)) continue;
    const box = placeOf(at);
    if (box) seen.push([at, box]);
  }
  const facts = root === document.body ? { seen: seen.map(([, box]) => box) } : { box: placeOf(root), name: root.matches("input, textarea, select, button, a") ? labelOf(root) || undefined : undefined, secret: isSecret(root) || undefined };
  return { url: location.href, title: document.title, text: text.slice(0, ${maxText}), cut: text.length > ${maxText}, elements, facts };
})()`);

/**
 * The page read used by the ref-based browser driver. It keeps the same selector
 * data as `readPageScript`, while also storing the current element map in Ovis's
 * isolated world. Refs are deliberately short so an agent can use them without
 * repeating a long CSS path.
 */
export const readRefsPageScript = script("read-refs", z.tuple([z.nullable(words), count, count, refWords, refWords]), (selector, maxText, maxElements, snapshotId, documentId) => `(() => {
  ${HELPERS}
  ${FACTS}
  let root;
  try { root = ${JSON.stringify(selector)} === null ? document.body : document.querySelector(${JSON.stringify(selector)}); } catch { root = null; }
  if (root === null) return { error: "not_found" };
  const text = root.innerText ?? "";
  const shown = (element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const drawn = (element) => shown(element) && element.checkVisibility({ opacityProperty: true });
  ${HINTS}
  const controls = [...root.querySelectorAll(${JSON.stringify(CONTROLS.join(", "))})].filter((element) => element.matches(${JSON.stringify(CONTROLS[0])}) ? shown(element) : drawn(element)), candidates = [];
  const tell = (some) => {
    for (const element of some) {
      if (candidates.length >= ${maxElements}) return;
      if (candidates.some(([one]) => one === element)) continue;
      candidates.push([element, selectorOf(element)]);
    }
  };
  const ranks = ${JSON.stringify(CONTROLS)}, ranked = ranks.map(() => []);
  for (const element of controls) ranked[ranks.findIndex((rank) => element.matches(rank))].push(element);
  ranked.forEach(tell);
  if (candidates.length < ${maxElements}) tell(hintsBeside(controls));
  candidates.sort(([one], [other]) => one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  const refs = new Map(), elements = candidates.map(([element, selector], index) => {
    const ref = "@e" + (index + 1);
    refs.set(ref, element);
    const found = { selector, ref, tag: element.tagName.toLowerCase(), name: nameOf(element) };
    const role = element.getAttribute("role"), type = element.getAttribute("type");
    if (role !== null) found.role = role;
    if (type !== null) found.type = type;
    if (element.getAttribute("href") !== null) found.href = element.href;
    return found;
  });
  const clean = (value) => value.replace(/\\s+/g, " ").trim().slice(0, 120).replace(/["\\\\]/g, "\\\\$&");
  const quote = String.fromCharCode(34);
  const snapshot = elements.map(({ ref, tag, role, name }) => ref + " " + (role || tag) + (name ? " " + quote + clean(name) + quote : "")).join("\\n");
  globalThis.__ovisBrowserRefs = { snapshot: ${JSON.stringify(snapshotId)}, document: ${JSON.stringify(documentId)}, elements: refs };
  const seen = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  if (root === document.body) for (let at = walk.nextNode(), left = ${MOST_WALKED}; at && seen.length < ${MOST_SEEN} && left > 0; at = walk.nextNode(), left -= 1) {
    if (!at.matches("h1, h2, h3, h4, p, li, td, label, a, button, input, textarea, select") || seen.some(([one]) => one.contains(at)) || !shown(at)) continue;
    const box = placeOf(at);
    if (box) seen.push([at, box]);
  }
  const facts = root === document.body ? { seen: seen.map(([, box]) => box) } : { box: placeOf(root), name: root.matches("input, textarea, select, button, a") ? labelOf(root) || undefined : undefined, secret: isSecret(root) || undefined };
  return { url: location.href, title: document.title, text: text.slice(0, ${maxText}), cut: text.length > ${maxText}, elements, snapshot, snapshot_id: ${JSON.stringify(snapshotId)}, document_id: ${JSON.stringify(documentId)}, facts };
})()`);

/** All targets use the same visibility and hit test, including AX nodes in a shadow root. */
const atElement = (value: string | null) => `
  ${HELPERS}
  ${FACTS}
  if (!element || !element.isConnected || element.nodeType !== 1) return { error: "not_found" };
  const before = element.getBoundingClientRect();
  element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const box = element.getBoundingClientRect();
  if (!box.width || !box.height) return { error: "hidden", facts: factsOf(element) };
  const x = Math.min(Math.max(box.left + box.width / 2, 0), innerWidth - 1);
  const y = Math.min(Math.max(box.top + box.height / 2, 0), innerHeight - 1);
  const facts = { ...factsOf(element), moved: Math.abs(before.top - box.top) >= 1 || Math.abs(before.left - box.left) >= 1 || undefined };
  for (let at = element; at; ) {
    const root = at.getRootNode(), top = root.elementFromPoint(x, y);
    if (!top || (top !== at && !at.contains(top))) return { error: "covered", facts };
    at = root.host;
  }
  const value = ${JSON.stringify(value)};
  if (value !== null) {
    if (element.localName !== "select" || element.matches(":disabled")) return { error: "not_select", facts };
    const option = [...element.options].find((one) => one.value === value && !one.matches(":disabled"));
    if (!option) return { error: "no_option", facts };
    if (!option.selected || element.selectedOptions.length !== 1) {
      element.selectedIndex = option.index;
      for (const type of ["input", "change"]) element.dispatchEvent(new Event(type, { bubbles: true, composed: type === "input" }));
    }
  }
  return { x, y, name: facts.name ?? "", facts };
`;
const bySelector = (selector: string) => `
  let element;
  try { element = document.querySelector(${JSON.stringify(selector)}); } catch { return { error: "not_found" }; }
`;
const byRef = (ref: string, snapshotId: string, documentId: string) => `
  const state = globalThis.__ovisBrowserRefs;
  if (!state || state.document !== ${JSON.stringify(documentId)} || (${JSON.stringify(snapshotId)} !== "" && state.snapshot !== ${JSON.stringify(snapshotId)})) return { error: "stale" };
  const element = state.elements.get(${JSON.stringify(ref)});
`;

export const findElementScript = script("find", z.tuple([words]), (selector) =>
  `(() => { ${bySelector(selector)} ${atElement(null)} })()`);
export const findRefElementScript = script("find-ref", z.tuple([refWords, refWords, refWords]), (ref, snapshotId, documentId) =>
  `(() => { ${byRef(ref, snapshotId, documentId)} ${atElement(null)} })()`);
export const selectElementScript = script("select-option", z.tuple([z.nullable(words), refWords, refWords, refWords, words]), (selector, ref, snapshotId, documentId, value) =>
  `(() => { ${selector === null ? byRef(ref, snapshotId, documentId) : bySelector(selector)} ${atElement(value)} })()`);
export const axElementScript = script("ax-element", z.tuple([z.nullable(words)]), (value) =>
  `function () { const element = this; ${atElement(value)} }`);

/** The `facts` of what has the keyboard, null where nothing has it. */
export const focusedScript = same("focused", `(() => {
  ${HELPERS}
  ${FACTS}
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element === null || element === document.body ? null : factsOf(element);
})()`);

/**
 * The text that is marked in the page, as a copy of it would have it: a page that writes a copy itself, as an editor does,
 * is asked for that. null where it has more than `most` characters, or stands in a frame of another site.
 */
export const markedScript = script("marked", z.tuple([count]), (most) => `(() => {
  let view = window, at = document.activeElement;
  for (;;) {
    if (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    else if (at?.localName === "iframe" || at?.localName === "frame") {
      if (!at.contentDocument) return null;
      view = at.contentWindow;
      at = view.document.activeElement;
    } else break;
  }
  const marks = view.getSelection(), from = marks.rangeCount ? marks.getRangeAt(0).startContainer : null;
  const field = at?.localName === "input" || at?.localName === "textarea" ? at : null;
  if (field?.type === "password") return "";
  const copy = new view.ClipboardEvent("copy", { bubbles: true, cancelable: true, composed: true, clipboardData: new view.DataTransfer() });
  (field ?? (from?.nodeType === 1 ? from : from?.parentElement) ?? view.document.body).dispatchEvent(copy);
  const text = \`\${copy.defaultPrevented ? copy.clipboardData.getData("text/plain") : marks}\`;
  return text.length > ${most} ? null : text;
})()`);

/**
 * What the mouse looks like at a point of the page, as CSS names it: where the page leaves that to the browser, over text
 * that can be marked it is the one for text.
 */
export const shapeScript = script("shape", z.tuple([point, point]), (x, y) => `(() => {
  let view = window, root = document, x = ${x}, y = ${y}, at = null;
  const shadowRoots = [];
  for (;;) {
    const hit = root.elementFromPoint(x, y);
    if (!hit || hit === at) break;
    at = hit;
    if (hit.shadowRoot) shadowRoots.push(root = hit.shadowRoot);
    else if (hit.localName === "iframe" && hit.contentDocument) {
      const { left, top } = hit.getBoundingClientRect();
      x -= left + hit.clientLeft;
      y -= top + hit.clientTop;
      view = hit.contentWindow;
      root = view.document;
    } else break;
  }
  if (!at) return "default";
  const { cursor, userSelect } = view.getComputedStyle(at), named = \`\${cursor}\`.split(",").at(-1).trim();
  if (named !== "auto") return named.length > 20 ? "default" : named;
  if (at.isContentEditable) return "text";
  const { offsetNode: node, offset: n } = view.document.caretPositionFromPoint?.(x, y, { shadowRoots }) ?? {};
  if (userSelect === "none" || node?.nodeType !== 3 || !at.contains(node)) return "default";
  const letters = view.document.createRange();
  letters.setStart(node, Math.max(0, n - 1));
  letters.setEnd(node, Math.min(node.length, n + 1));
  return [...letters.getClientRects()].some(({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom) ? "text" : "default";
})()`);

/** So many options of a list are told at most, and so many letters of each. */
const MOST_OPTIONS = 1_000, MOST_LABEL = 100;
/** `finds` what has the keyboard, `at`, and which one of those is `open`: in a shadow root only one that has the keyboard. */
const FINDS = `const finds = (which) => {
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    return { at, open: document.querySelector(which + ":open") ?? (at?.matches(which + ":open") ? at : null) };
  };`;
/**
 * On a Mac a list is a menu of the system, which closes by itself where no window shows the page, before anybody can ask for it.
 * So each frame notes the one that a press or a key has opened as soon as all is done that this does, by Chrome or by the page,
 * and forgets it as that loses the keyboard: Chrome closes it then, and a page may give the keyboard back.
 */
export const noteListsScript = same("note-lists", `(() => {
  ${FINDS}
  const looks = () => {
    const { at, open } = finds("select");
    if (!open) return;
    (globalThis.ovis ??= {}).noted = { list: open, at };
    at?.addEventListener("blur", () => { ovis.noted = undefined; }, { once: true });
  };
  for (const type of ["mousedown", "mouseup", "click", "keydown", "keypress", "keyup"]) addEventListener(type, () => {
    if (type.endsWith("down") && globalThis.ovis) ovis.noted = undefined;
    scheduler.postTask(looks, { priority: "user-blocking" });
  }, true);
})()`);
/**
 * The field whose list or picker is open (page-fields.ts PagePick), or the frame that has the keyboard, by where it is and how
 * much larger the page shows it than it is; null where there is neither. The next scripts find it as `ovis`. A list that is
 * drawn in the page itself is in its pictures, and stays as it is: one of the page's own, and any of which several can be chosen.
 */
export const openFieldScript = same("open-field", `(() => {
  ${FINDS}
  const { at, open } = finds(":is(select, input)");
  // one that was noted is taken for open only while nothing else has got the keyboard, and until somebody has told of it
  const noted = globalThis.ovis?.noted, field = open ?? (noted?.at === at ? noted.list : null), it = field ?? (at?.localName === "iframe" || at?.localName === "frame" ? at : null);
  if (!it || (it.localName === "select" && (it.multiple || getComputedStyle(it, "::picker(select)").appearance === "base-select"))) return null;
  const { x, y, width, height } = it.getBoundingClientRect();
  if (!field) {
    (globalThis.ovis ??= {}).frame = it;
    const wide = width / it.offsetWidth || 1, high = height / it.offsetHeight || 1;
    return { x: x + it.clientLeft * wide, y: y + it.clientTop * high, wide, high };
  }
  const place = { x, y, width, height };
  if (it.localName === "input") {
    globalThis.ovis = { field };
    return { ...place, kind: it.type, value: it.value, min: it.min || undefined, max: it.max || undefined, step: it.step || undefined };
  }
  const options = [...it.options].filter((one) => ![one, one.parentElement].some((shown) => getComputedStyle(shown).display === "none")), chosen = options.indexOf(it.selectedOptions[0]);
  globalThis.ovis = { field, options, noted, found: noted };
  return {
    ...place, kind: "list", value: chosen < 0 ? "" : String(chosen), more: Math.max(0, options.length - ${MOST_OPTIONS}) || undefined,
    options: options.slice(0, ${MOST_OPTIONS}).map((one) => {
      const { parentElement: group } = one;
      return { label: one.label.slice(0, ${MOST_LABEL}), group: group.localName === "optgroup" ? group.label.slice(0, ${MOST_LABEL}) : undefined, off: one.matches(":disabled") || undefined };
    }),
  };
})()`);

/** The frame that was found there. */
export const foundFrameScript = same("found-frame", "ovis.frame");

/** Forgets the one that was noted as it was found: it is told of once. One that was opened since is noted anew. */
export const toldFieldScript = same("told-field", "ovis.noted === ovis.found && (ovis.noted = undefined)");

/**
 * Closes what that field has open, and nothing that was opened since: for a moment, of which nothing is drawn, it is shown in another way,
 * and with that Chrome takes its window away. The page hears of that only where it insists on how the field is shown: then its style is
 * another one for that moment. A key would close whatever is open by then, and just after it opened leaves some of them open.
 */
export const closeFieldScript = same("close-field", `(() => {
  const { field } = ovis, { style } = field, { display } = getComputedStyle(field), other = (display.startsWith("inline") ? "inline-" : "") + (display.endsWith("flex") ? "block" : "flex");
  // Chrome works out how it is shown once somebody asks
  const isOpen = () => getComputedStyle(field).display && field.matches(":open");
  const shown = field.animate({ display: [other, other] }, { duration: 1, fill: "both" }), insists = isOpen();
  shown.cancel();
  if (!insists) return;
  const had = field.hasAttribute("style"), was = [style.getPropertyValue("display"), style.getPropertyPriority("display")];
  style.setProperty("display", other, "important");
  isOpen();
  style.setProperty("display", ...was);
  if (!had) field.removeAttribute("style");
})()`);

/** Gives the field found last that value, unless it has gone, has it already or does not take it. */
export const chooseScript = script("choose", z.tuple([words]), (value) => `(() => {
  const { field, options } = ovis, value = ${JSON.stringify(value)}, before = field.value;
  if (!field.isConnected || field.matches(":disabled")) return;
  if (options) {
    const option = options[value === "" ? -1 : Number(value)];
    if (![...field.options].includes(option) || option.selected || option.matches(":disabled")) return;
    option.selected = true;
  } else {
    if (value === before) return;
    field.value = value;
    if (field.value !== value) { field.value = before; return; }
  }
  for (const type of ["input", "change"]) field.dispatchEvent(new Event(type, { bubbles: true, composed: type === "input" }));
})()`);

/** What a field wants that asks for a file (page-files.ts), and whose site it is on. */
export const fileFieldScript = same("file-field", "function () { return { from: location.host, takes: this.accept, many: this.multiple, folder: this.webkitdirectory }; }");
/**
 * A part of a file for a field in a Chrome that has none of this PC's files: so its bytes go there, and wait beside the page until all of
 * them are there. `set`: what they are given together. Whatever waited there of another one is dropped.
 */
export const filePartScript = script("file-part", z.tuple([z.string().check(z.regex(/^[\w-]{1,64}$/)), count, z.string().check(z.maxLength(MOST_PART), z.regex(/^[A-Za-z0-9+/]*={0,2}$/))]), (set, nth, part) => `function () {
  if (globalThis.ovisFiles?.set !== "${set}") globalThis.ovisFiles = { set: "${set}", parts: [] };
  (ovisFiles.parts[${nth}] ??= []).push(Uint8Array.from(atob("${part}"), (one) => one.charCodeAt(0)));
}`);
/** Gives the field all of that `set`, as if they had been picked there, and says whether it has them: each file by its name, its kind, when it was changed and how long it is. */
export const giveFilesScript = script("give-files", z.tuple([z.string().check(z.regex(/^[\w-]{1,64}$/)), z.array(z.tuple([z.string().check(z.maxLength(MAX_SELECTOR)), z.string().check(z.maxLength(200)), count, count]))]), (set, files) => `function () {
  const held = globalThis.ovisFiles, has = new DataTransfer();
  globalThis.ovisFiles = undefined;
  if (this.type !== "file" || held?.set !== "${set}") return false;
  for (const [nth, [name, type, lastModified, size]] of ${JSON.stringify(files)}.entries()) {
    const file = new File(held.parts[nth] ?? [], name, { type, lastModified });
    if (file.size !== size) return false;
    has.items.add(file);
  }
  this.files = has.files;
  for (const type of ["input", "change"]) this.dispatchEvent(new Event(type, { bubbles: true, composed: type === "input" }));
  return true;
}`);
/** Tells it that nobody picked one, as a browser does. */
export const noFileScript = same("no-file", `function () { this.dispatchEvent(new Event("cancel", { bubbles: true })); }`);

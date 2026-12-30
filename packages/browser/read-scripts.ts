/**
 * What an agent reads of a page (apps/host/services/browser/page-parts.ts): of the page itself, and of each frame in it by itself. As those of
 * page-scripts.ts each is known by its name to an extension too, which has them by bridge.ts.
 */
import * as z from "zod/mini";
import { MAX_OPTION, MAX_READ_LABEL, MAX_READ_OPTIONS } from "../protocol/browser-control.ts";
import { CONTROLS, count, FACTS, FOUND, HANDS_ON, HELPERS, HINTS, MOST_SEEN, MOST_WALKED, OPTIONS, point, refWords, same, type Script, script, words } from "./page-scripts.ts";

/** So many options are told of each list in a read of more than that list, and what each takes of MAX_READ_OPTIONS beside its words. */
const MOST_LISTED = 50, EACH_OPTION = 40;
/** For each list so much of that is kept for the one that is chosen there, of which so many letters are told where there is no more. */
const FOR_CHOSEN = 80, SHORT_LABEL = 39;
/** So many letters are told of what stands in a field, and of a name or an address in the line of its element: `elements` has all of it. */
const MOST_VALUE = 200, MOST_WORDS = 100;
/** A frame that is smaller than that across or down shows nothing: those that count visitors are. */
const LEAST_FRAME = 24;

/**
 * Who asks here whether somebody is a person, by the frame or the page that it shows for that; null where nobody does. It is only told of: a
 * person answers that. What runs without anybody seeing it, as most of reCAPTCHA does, asks nobody.
 */
const CAPTCHA = String.raw`
  const captchaOf = () => {
    const seen = (one) => { const { width, height } = one.getBoundingClientRect(); return width >= 30 && height >= 30 && (one.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ?? true); };
    if (/^(?:Just a moment|Attention Required|잠시만 기다리십시오|잠시만 기다려 주세요|しばらくお待ちください|请稍候)/i.test(document.title) || document.querySelector("#challenge-form, #challenge-stage, #challenge-running, #cf-challenge-running")) return "Cloudflare";
    const press = document.querySelector("#px-captcha"), frames = all(document, "iframe").filter((one) => !/size=invisible/.test(one.src) && seen(one)).map((one) => one.src);
    if (press && seen(press)) return "PerimeterX";
    return Object.entries({
      DataDome: /captcha-delivery\.com/, Turnstile: /challenges\.cloudflare\.com/, reCAPTCHA: /\/recaptcha\/(?:api2|enterprise)\/(?:anchor|bframe)/, hCaptcha: /hcaptcha\.com/, Arkose: /arkoselabs\.com|funcaptcha\.com/,
    }).find(([, its]) => frames.some((from) => its.test(from)))?.[0] ?? null;
  };
`;
export const captchaScript: Script = same("captcha", `(() => { ${HELPERS} ${CAPTCHA} return captchaOf(); })()`);

const SHOWN = String.raw`
  const shown = (element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const drawn = (element) => shown(element) && element.checkVisibility({ opacityProperty: true });
  // the part of the window in which what stands in that element can be seen: what scrolls, or cuts off, shows a part alone
  const views = new Map(), viewOf = (element) => {
    if (!element || element === document.body || element === document.documentElement) return { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    let view = views.get(element);
    if (!view) {
      const style = getComputedStyle(element);
      view = viewOf(style.position === "fixed" ? null : up(element));
      if (/auto|scroll|hidden|clip/.test(style.overflowX + style.overflowY)) {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        view = { left: Math.max(view.left, left), top: Math.max(view.top, top), right: Math.min(view.right, right), bottom: Math.min(view.bottom, bottom) };
      }
      views.set(element, view);
    }
    return view;
  };
  const inView = (box, around) => { const { left, top, right, bottom } = viewOf(around); return right > left && bottom > top && box.right > left && box.bottom > top && box.left < right && box.top < bottom; };
  const isInView = (element) => inView(element.getBoundingClientRect(), getComputedStyle(element).position === "fixed" ? null : up(element));
  // an editor for a code or a password: what is written there is told as little as what stands in such a field
  const isKept = (element) => element.matches("[contenteditable]") && isSecret(element);
`;
/** The words of a part of the page as it shows them, as innerText has them, which knows nothing of what stands in a shadow root, and all of what is written in an editor that is to be kept. `visible`: of what is in view now alone. */
const TEXT = String.raw`
  const textOf = (root, visible = false, most = Infinity) => {
    const through = new Set(), marks = (root) => {
      for (const one of root.querySelectorAll("*")) {
        if (!one.shadowRoot && one.localName !== "slot" && !isKept(one)) continue;
        for (let at = one; at && !through.has(at); at = at.parentElement) through.add(at);
        if (one.shadowRoot) marks(one.shadowRoot);
      }
    };
    marks(root);
    if (root.shadowRoot || isKept(root)) through.add(root);
    if (root.shadowRoot) marks(root.shadowRoot);
    if (!visible && through.size === 0) return root.innerText ?? "";
    let text = "";
    const breaks = () => { if (text !== "" && !text.endsWith("\n")) text += "\n"; };
    const into = (node, isHidden) => {
      if (text.length > most) return;
      if (node.nodeType === 3) {
        if (isHidden) return;
        const words = node.data.replace(/\s+/g, " ");
        if (visible && words.trim() !== "") {
          const range = document.createRange();
          range.selectNodeContents(node);
          if (!inView(range.getBoundingClientRect(), up(node))) return;
        }
        text += /\s$/.test(text) ? words.trimStart() : words;
        return;
      }
      if (node.nodeType !== 1 || /^(?:script|style|noscript|template|textarea|select|svg)$/.test(node.localName) || isKept(node)) return;
      const style = getComputedStyle(node), isBlock = node.localName === "br" || !/^(?:inline|contents)/.test(style.display);
      if (style.display === "none") return;
      if (isBlock) breaks();
      if (!visible && !through.has(node)) text += node.innerText ?? "";
      else {
        const put = node.localName === "slot" ? node.assignedNodes() : [];
        for (const one of node.shadowRoot ? node.shadowRoot.childNodes : put.length > 0 ? put : node.childNodes) into(one, style.visibility === "hidden");
      }
      if (isBlock) breaks();
    };
    into(root, false);
    return text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  };
`;

/** The frames in a part of the page in which something can be seen. */
const IN_FRAMES = String.raw`
  const framesIn = (root) => all(root, "iframe, frame").filter((one) => { const { width, height } = one.getBoundingClientRect(); return drawn(one) && width >= ${LEAST_FRAME} && height >= ${LEAST_FRAME}; });
`;
/**
 * What is read: the part that `selector` names, or all of it, and with `visible` only what is in view there now. Its refs go on after `first`,
 * as those of the page and of its frames stand side by side.
 */
const Asked = z.strictObject({ selector: z.nullable(words), visible: z.boolean(), first: count, maxText: count, maxElements: count, snapshotId: refWords, documentId: refWords });
export type AskedRead = z.infer<typeof Asked>;

const READS = (maxElements: number): string => String.raw`
  let root;
  try { root = selector === null ? document.body : named(selector); } catch { root = null; }
  // one that has just come has nothing in it yet
  if (!root) return selector === null ? { url: location.href, title: document.title, text: "", cut: false, elements: [], snapshot: "", frames: 0, facts: {} } : { error: "not_found" };
  const text = textOf(root, visible, maxText);
  let room = 0;
  const told = new Map(), cut = (text, most = ${MAX_READ_LABEL}) => text.length > most ? text.slice(0, most) + "…" : text;
  const optionsOf = (list) => {
    const most = list === root ? Infinity : ${MOST_LISTED}, options = [];
    let more = 0, chosen = false, full = false;
    // of those too that are only counted: one that comes in the place of such a one later is another one
    told.set(list, new Map([...list.options].map((one, index) => [index, saysOf(one)])));
    for (const [index, option] of [...list.options].entries()) {
      if (!isShown(option)) continue;
      // the one that is chosen is told wherever it stands and whatever room is left, and of several the first
      const first = option.selected && !chosen;
      if (!first && (full || (options.length >= most && !option.selected))) { more += 1; continue; }
      const { value, parentElement: group } = option, one = { index, label: cut(wordsOf(option.label)) };
      if (value.length <= ${MAX_OPTION}) one.value = value;
      if (group.localName === "optgroup") one.group = cut(wordsOf(group.label));
      if (option.selected) one.selected = true;
      if (option.matches(":disabled")) one.disabled = true;
      const takes = ${EACH_OPTION} + one.label.length + (one.value ?? "").length + (one.group ?? "").length;
      if (!full && takes <= room) room -= takes;
      else {
        full = true;
        if (!first) { more += 1; continue; }
        if (takes > ${FOR_CHOSEN}) {
          one.label = cut(one.label, ${SHORT_LABEL});
          delete one.value;
          delete one.group;
        }
      }
      chosen ||= first;
      options.push(one);
    }
    return { options, ...more > 0 && { more_options: more }, ...list.multiple && { multiple: true } };
  };
  // a field or a list that is read alone is told of itself, with what it has
  ${FOUND(maxElements, `root.matches(${JSON.stringify(CONTROLS.join(", "))}) ? [root] : []`)}
  const candidates = new Set();
  let more = 0;
  const tell = (some) => {
    for (const element of some) {
      if (candidates.has(element) || (visible && !isInView(element))) continue;
      if (candidates.size >= maxElements) more += 1; else candidates.add(element);
    }
  };
  // a label that stands for its field has the rank of that
  const ranks = ${JSON.stringify(CONTROLS)}, ranked = ranks.map(() => []);
  for (const element of controls) ranked[Math.max(0, ranks.findIndex((rank) => element.matches(rank)))].push(element);
  ranked.forEach(tell);
  if (candidates.size < maxElements) tell(hintsBeside(controls));
  // in the order of the page, where what stands in a shadow root stands with whatever has that
  const placeIn = (element) => { const at = [element]; for (let host = element.getRootNode().host; host; host = host.getRootNode().host) at.unshift(host); return at; };
  const places = new Map([...candidates].map((element) => [element, placeIn(element)]));
  const inOrder = [...candidates].sort((one, other) => {
    const [a, b] = [places.get(one), places.get(other)], at = a.findIndex((its, n) => its !== b[n]);
    if (at === -1) return -1;
    return b[at] === undefined ? 1 : a[at].compareDocumentPosition(b[at]) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  });
  room = ${MAX_READ_OPTIONS} - inOrder.filter((element) => element.localName === "select").length * ${FOR_CHOSEN};
  const isWritten = (element) => element.isContentEditable || element.matches("textarea, input:not([type=checkbox], [type=radio], [type=file], [type=button], [type=submit], [type=reset], [type=image], [type=hidden], [type=range])");
  const refs = new Map(), elements = inOrder.map((element, index) => {
    const ref = "@e" + (first + index + 1);
    refs.set(ref, element);
    const found = { ref, tag: element.tagName.toLowerCase(), name: isKept(element) ? labelOf(element) : nameOf(element) };
    // no selector leads into a shadow root
    if (element.getRootNode() === document) found.selector = selectorOf(element);
    const role = element.getAttribute("role"), type = element.getAttribute("type"), is = (name) => element.getAttribute("aria-" + name);
    if (role !== null) found.role = role;
    if (type !== null) found.type = type;
    if (element.getAttribute("href") !== null) found.href = addressOf(element);
    // what stands in it by now, but for what is a secret: of that only that there is something
    if (isWritten(element)) {
      const value = element.isContentEditable ? element.innerText : element.value;
      if (value) Object.assign(found, isSecret(element) ? { filled: true } : { value: cut(wordsOf(value), ${MOST_VALUE}) });
    }
    if (element.matches("input[type=checkbox], input[type=radio]") ? element.checked : is("checked") === "true" || is("pressed") === "true") found.checked = true;
    if (is("selected") === "true") found.selected = true;
    if (is("expanded") !== null) found.expanded = is("expanded") === "true";
    if (element.matches(":disabled") || is("disabled") === "true") found.disabled = true;
    if (element.localName === "select") Object.assign(found, optionsOf(element));
    return found;
  });
  // one line for each, which says all that is needed to use it
  const KINDS = { checkbox: "checkbox", radio: "radio", submit: "button", button: "button", reset: "button", image: "button", range: "slider", file: "file", search: "searchbox", number: "spinbutton" };
  const kindOf = ({ role, tag, type, multiple }, element) => role?.split(" ")[0] || (tag === "a" ? "link" : tag === "summary" ? "button" : tag === "select" ? multiple ? "listbox" : "combobox" : tag === "input" ? KINDS[element.type] ?? (type && type !== "text" ? "textbox[" + type + "]" : "textbox") : tag === "textarea" || element.isContentEditable ? "textbox" : tag);
  const quoted = (text) => JSON.stringify(cut(wordsOf(text), ${MOST_WORDS})), near = (href) => cut(href.startsWith(location.origin + "/") ? href.slice(location.origin.length) : href, ${MOST_WORDS});
  const optionLine = ({ label, value, selected, disabled }) => quoted(label) + (label === "" && value ? "=" + quoted(value) : "") + (selected ? " selected" : "") + (disabled ? " disabled" : "");
  const snapshot = elements.map((one) => [
    one.ref, kindOf(one, refs.get(one.ref)), one.name && quoted(one.name), one.value !== undefined && one.value !== one.name && "value=" + quoted(one.value), one.filled && "filled", one.checked && "checked", one.selected && "selected",
    one.expanded !== undefined && "expanded=" + one.expanded, one.disabled && "disabled", one.options && "options=[" + one.options.map(optionLine).join(", ") + "]" + (one.more_options ? " and " + one.more_options + " more" : ""), one.href && "-> " + near(one.href),
  ].filter(Boolean).join(" ")).join("\n");
  globalThis.__ovisBrowserRefs = { snapshot: snapshotId, document: documentId, elements: refs, told };
  // the frames that it shows are read each by itself, by its place here
  const frames = globalThis.__ovisFrames = framesIn(root).filter((one) => !visible || isInView(one));
  const seen = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  if (root === document.body) for (let at = walk.nextNode(), left = ${MOST_WALKED}; at && seen.length < ${MOST_SEEN} && left > 0; at = walk.nextNode(), left -= 1) {
    if (!at.matches("h1, h2, h3, h4, p, li, td, label, a, button, input, textarea, select") || seen.some(([one]) => one.contains(at)) || !shown(at)) continue;
    const box = placeOf(at);
    if (box) seen.push([at, box]);
  }
  const facts = root === document.body ? { seen: seen.map(([, box]) => box) } : { box: placeOf(root), name: root.matches("input, textarea, select, button, a") ? labelOf(root) || undefined : undefined, secret: isSecret(root) || undefined };
  return { url: location.href, title: document.title, text: text.slice(0, maxText), cut: text.length > maxText, elements, ...more > 0 && { more_elements: more }, snapshot, frames: frames.length, captcha: captchaOf() ?? undefined, facts };
`;
/**
 * A part of the page as it is read: its words, and what can be clicked or written in, which it keeps by its ref in Ovis's own world for what is
 * done there next. A ref is short, so that nobody has to repeat the path to an element.
 */
export const readRefsPageScript = script("read-refs", z.tuple([Asked]), (asked) => `(() => {
  const { selector, visible, first, maxText, maxElements, snapshotId, documentId } = ${JSON.stringify(asked)};
  ${HELPERS} ${FACTS} ${SHOWN} ${HANDS_ON} ${HINTS} ${OPTIONS} ${TEXT} ${IN_FRAMES} ${CAPTCHA}
  ${READS(asked.maxElements)}
})()`);

/** The frame that the latest read has found in that place, or the last look for what somebody waits for (`looked`). */
export const frameScript = script("frame", z.tuple([count, z.boolean()]), (nth, looked) => `globalThis.${looked ? "__ovisLooked" : "__ovisFrames"}?.[${nth}]`);
/** Where a point of that frame is in what it stands in, once that is in view, or why nobody can press there. What stands around it may scroll a moment after it has. */
export const framePointScript = script("frame-point", z.tuple([count, point, point]), (nth, x, y) => `(async () => {
  ${HELPERS}
  const frame = globalThis.__ovisFrames?.[${nth}];
  if (!frame?.isConnected) return { error: "stale" };
  const place = () => {
    const box = frame.getBoundingClientRect(), style = getComputedStyle(frame), wide = box.width / frame.offsetWidth || 1, high = box.height / frame.offsetHeight || 1;
    return [box.left + (frame.clientLeft + parseFloat(style.paddingLeft) + ${x}) * wide, box.top + (frame.clientTop + parseFloat(style.paddingTop) + ${y}) * high];
  };
  const isIn = ([x, y]) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
  let at = place();
  if (!isIn(at)) {
    frame.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    at = place();
    // it may be larger than what is in view
    if (!isIn(at)) scrollBy({ left: at[0] - innerWidth / 2, top: at[1] - innerHeight / 2, behavior: "instant" });
  }
  for (let left = 10; left > 0; left -= 1) {
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const was = at;
    at = place();
    if (was[0] === at[0] && was[1] === at[1]) break;
  }
  if (!isIn(at)) return { error: "hidden" };
  for (let one = frame; one; one = one.getRootNode().host) { const top = one.getRootNode().elementFromPoint(...at); if (top !== one && !one.contains(top)) return { error: "covered" }; }
  return { x: at[0], y: at[1] };
})()`);

const Sought = z.union([z.strictObject({ text: words }), z.strictObject({ selector: words })]);
/** Whether what somebody waits for is there, and can be seen, and how many frames there are in which it may be. Words count however they are broken into lines, and written large or small. */
export const hasScript = script("has", z.tuple([Sought]), (sought) => `(() => {
  ${HELPERS} ${FACTS} ${SHOWN} ${TEXT} ${IN_FRAMES}
  const { text, selector } = ${JSON.stringify(sought)}, plain = (text) => text.replace(/\\s+/g, " ").trim().toLowerCase();
  // beside those of the latest read, whose refs go by their places
  const frames = globalThis.__ovisLooked = document.body ? framesIn(document.body) : [];
  return { has: selector !== undefined ? all(document, selector).some(shown) : !!document.body && plain(textOf(document.body)).includes(plain(text)), frames: frames.length };
})()`);

/** Has what is written next go after all that the field has, where a click has put the caret somewhere in it. Where the page has marked something itself, that is what is to be replaced, and stays so. */
export const toEndScript: Script = same("to-end", `(() => {
  let field = document.activeElement;
  while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
  if (field?.localName === "textarea" || field?.localName === "input") {
    // some kinds do not say where the caret is
    if (field.selectionStart !== null && field.selectionStart === field.selectionEnd) field.setSelectionRange(field.value.length, field.value.length);
    return;
  }
  if (!field?.isContentEditable) return;
  const root = field.getRootNode(), marks = (root.getSelection ? root : document).getSelection();
  if (!marks?.isCollapsed) return;
  marks.selectAllChildren(field);
  marks.collapseToEnd();
})()`);

const Items = z.strictObject({ items: words, fields: z.record(z.string().check(z.maxLength(60)), words), most: count, pushes: z.boolean() });
/** So many letters are told of a part of an item, and of one of which no part is named. */
const MOST_PART = 1_000;
/**
 * What a page repeats, as its posts, results or rows, each by the parts that somebody names: `selector`, `selector@attribute`, or `@attribute`
 * of the item itself. And what scrolls it: where the mouse is to be for that, how far is left, and what tells that it is another list by now.
 * `pushes`: it is scrolled by this, as one that hears no wheel.
 */
export const itemsScript = script("items", z.tuple([Items]), (asked) => `(() => {
  const { items, fields, most, pushes } = ${JSON.stringify(asked)};
  ${HELPERS} ${FACTS} ${SHOWN} ${TEXT}
  let those;
  try { those = all(document, items); } catch { return { error: "selector" }; }
  const plain = (text) => (text ?? "").replace(/\\s+/g, " ").trim(), valueOf = (item, part) => {
    const [, selector, name] = /^(.*?)(?:@([\\w:-]+))?$/s.exec(part), its = selector.trim() === "" ? item : item.querySelector(selector);
    if (!its) return null;
    if (name === undefined) return plain(textOf(its)).slice(0, ${MOST_PART});
    // what stands in a field by now, but for what is a secret
    if (name.toLowerCase() === "value" && "value" in its) return isSecret(its) ? null : String(its.value);
    // an address is told in whole
    return (name === "href" ? addressOf(its) : name === "src" && its.src) || its.getAttribute(name);
  };
  const parts = Object.entries(fields);
  let rows;
  try { rows = those.slice(0, most).map((item) => parts.length > 0 ? Object.fromEntries(parts.map(([name, part]) => [name, valueOf(item, part)])) : { text: plain(textOf(item)).slice(0, ${MOST_PART}), link: (item.closest("a[href]") ?? item.querySelector("a[href]"))?.href ?? null }); } catch { return { error: "field" }; }
  const page = document.scrollingElement ?? document.documentElement, first = those.find(shown) ?? those[0], starts = (item) => item ? plain(textOf(item)).slice(0, 40) : "";
  let scroller = first ?? page;
  while (scroller && scroller !== page && !(/auto|scroll/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight + 1)) scroller = up(scroller);
  scroller ??= page;
  if (pushes) scroller.scrollBy({ top: scroller.clientHeight * 0.9, behavior: "instant" });
  const box = scroller === page ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight } : scroller.getBoundingClientRect(), middle = (from, to, most) => (Math.max(0, from) + Math.min(most, to)) / 2;
  return {
    rows, x: middle(box.left, box.right, innerWidth), y: middle(box.top, box.bottom, innerHeight), by: Math.round(scroller.clientHeight * 0.9), top: scroller.scrollTop, left: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
    says: [those.length, scroller.scrollHeight, starts(those[0]), starts(those.at(-1))].join("|"),
  };
})()`);

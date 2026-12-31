/**
 * Scripts that run inside the page, for an agent's control of it (browser-control.ts) and for a person who has it
 * (next-pages.ts), as source text: the host is typed without the DOM, and these see nothing of the host. Each is one
 * expression for the DevTools Protocol's Runtime.evaluate, with its arguments as JSON, and answers JSON.
 * scripts/browser-control-live.ts and scripts/browser-page-live.ts run them in a real Chrome.
 */
import * as z from "zod/mini";
import { MAX_OPTION, MAX_SELECTOR } from "../protocol/browser-control.ts";

/** Those that keep something there, or are asked in a frame, have a world of their own beside the page's, which sees nothing of it. They keep it under the same name. */
export const WORLD = "ovis";

/** What a script is called, and what it was given. */
interface Called { readonly script: string; readonly given: readonly unknown[] }
class Text extends String { constructor(text: string, readonly called: Called) { super(text); } }
/** One of the scripts here. For Chrome, and for whoever reads it, it is its text; the gate of the person's own Chrome (gate.ts) lets no other text through. */
export type Script = Text;
export const isScript = (given: unknown): given is Script => given instanceof Text;

const KNOWN = new Map<string, (given: unknown) => Script | undefined>();
/**
 * The one of that name, where it takes what it is `given`: an extension of Ovis's own has its text from here, and never from a server. That
 * may be an older one. So a script that is to do something else than it did gets another name, which an older extension refuses.
 */
export const scriptOf = (name: string, given: unknown): Script | undefined => KNOWN.get(name)?.(given);
export function script<Given extends readonly unknown[]>(name: string, takes: z.ZodMiniType<Given>, text: (...given: Given) => string): (...given: Given) => Script {
  const writes = (...given: Given): Script => new Text(text(...given), { script: name, given });
  KNOWN.set(name, (given) => {
    const its = takes.safeParse(given);
    return its.success ? writes(...its.data) : undefined;
  });
  return writes;
}
export const same = (name: string, text: string): Script => script(name, z.tuple([]), () => text)();
/** What stands in a text as it is may be nothing but a number. */
/** So long a part of a file may be, as base64. */
const MOST_PART = 400_000;
export const words = z.string().check(z.maxLength(MAX_SELECTOR)), refWords = z.string().check(z.maxLength(200)), count = z.int().check(z.gte(0)), point = z.number();

/** The address and the title of the page. */
export const whereScript = same("where", "[location.href, document.title]");
/** Answered once the page runs what it is given again. */
export const nothingScript = same("nothing", "0");
/** And that once it is through with all that it has to do before, as with sending a form that was pressed. */
export const turnScript = same("turn", "new Promise((goes) => { setTimeout(goes); })");

/** Answered once the page has drawn itself a few times: with the second one Chrome has the frames in it where they are again. */
export const drawsScript = same("draws", "new Promise((resolve) => { let left = 3; const next = () => { if (left-- > 0) requestAnimationFrame(next); else resolve(0); }; next(); })");

export const HELPERS = String.raw`
  // what a page draws in an open shadow root is as much a part of it as all else: what it stands in, what is under it, and what a click meets there
  const up = (element) => element.parentElement ?? element.getRootNode?.().host ?? null;
  const all = (root, selector) => {
    const into = (root) => {
      const every = [...root.querySelectorAll("*")];
      return every.some((one) => one.shadowRoot) ? every.flatMap((one) => [...one.matches(selector) ? [one] : [], ...one.shadowRoot ? into(one.shadowRoot) : []]) : [...root.querySelectorAll(selector)];
    };
    return [...root.shadowRoot ? into(root.shadowRoot) : [], ...into(root)];
  };
  const over = (x, y) => {
    let top = document.elementFromPoint(x, y);
    for (let inner = top?.shadowRoot?.elementFromPoint(x, y); inner && inner !== top; inner = top.shadowRoot?.elementFromPoint(x, y)) top = inner;
    return top;
  };
  // of several that a selector names the first that can be seen is meant: a page may have another one for a smaller screen
  const named = (selector) => {
    const those = [...document.querySelectorAll(selector)], some = those.length > 0 ? those : all(document, selector);
    return some.find((one) => { const { width, height } = one.getBoundingClientRect(); return width > 0 && height > 0; }) ?? some[0] ?? null;
  };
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
  // one that a picture is drawn of has it in another form
  const addressOf = ({ href }) => typeof href === "string" ? href : URL.parse?.(href?.baseVal ?? "", document.baseURI)?.href ?? "";
  const nameOf = (element) => {
    const button = element.type === "submit" || element.type === "button";
    const said = element.getAttribute("aria-label") ?? (element.labels && element.labels[0] ? element.labels[0].innerText : null)
      ?? ((element.innerText ?? (element.localName === "a" ? element.textContent : "")) || element.placeholder || (button ? element.value : "") || (element.localName === "svg" && element.querySelector("title")?.textContent) || element.getAttribute("title") || element.getAttribute("alt")
        || (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => (id && document.getElementById(id)?.textContent) || "").join(" "));
    return said.replace(/\s+/g, " ").trim().slice(0, 80);
  };
`;

/** What whoever is shown an act of the agent is told of the element that it is about. */
export const FACTS = String.raw`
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
export const MOST_SEEN = 8, MOST_WALKED = 3_000;

/**
 * What is a control by what it is, or by the role that the page gives it, in the order in which they are told of where there are too
 * many: a long list that is open takes the place of no button. One that only holds others, as a listbox does, is none.
 */
export const CONTROLS = [
  "a[href], button, input:not([type=hidden]), textarea, select, summary, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], [contenteditable=''], [contenteditable=true]",
  "[role=radio], [role=switch], [role=combobox], [role=menuitemcheckbox], [role=menuitemradio], [role=searchbox], [role=textbox], [role=spinbutton], [role=slider]",
  "[role=option]",
];

/** What says itself that it does something as it is pressed. */
const ACTS = "[onclick], [onmousedown], [onmouseup], [onpointerdown], [onpointerup]";
/** What lies over a field that a press is all it takes may be a label of its own, which hands the click on to it: but for what does something else there. And a field may lie over its label. */
export const HANDS_ON = String.raw`
  const isPressed = (element) => element?.localName === "input" && /^(?:file|checkbox|radio)$/.test(element.type) && !element.matches(":disabled");
  const handsOn = (element, top) => {
    if (element.localName === "label") return top === element.control && isPressed(top) && !element.matches(${JSON.stringify(ACTS)});
    const label = isPressed(element) ? [...element.labels ?? []].find((one) => one.contains(top)) : undefined;
    for (let at = top; label && at !== label; at = at.parentElement) if (at.matches(${JSON.stringify(`${CONTROLS.join(", ")}, a, ${ACTS}, [tabindex], [role=treeitem]`)})) return false;
    return label !== undefined && !label.matches(${JSON.stringify(ACTS)});
  };
`;

/** So many elements are asked whether they may be controls that the page does not call so. */
const MOST_ASKED = 20_000;
/** So many file fields, checkboxes and radio buttons are asked whether a click reaches them. Of any other its label is told of as a hint is. */
const MOST_PRESSED = 400;
/** So long is asked what clicks would meet: thousands of words in one paragraph make each answer slow. Nobody can tell of the rest, as of what is out of view. */
const MOST_MEETING_MS = 500;
/**
 * `hintsBeside` the controls: what can be clicked by no more than a sign of it, as a span with the hand of the mouse. The hand is
 * handed down to all that stands in such an element, so only the outermost has it of its own. What holds another control is left
 * out, as a card around its link: a click on its middle may press that one.
 */
export const HINTS = String.raw`
  const LIST = "ul, ol, menu, table, thead, tbody", hand = (style) => /pointer$/.test(style.cursor), scrolls = (style) => /auto|scroll/.test(style.overflowX + style.overflowY);
  const signed = (element, style) => element.matches("a:not([href]), [onclick], [role=treeitem]")
    || (element.matches("[tabindex]:not([tabindex^='-']):is(:not([role]), [role=gridcell], [role=listbox])") && !scrolls(style));
  const hintsBeside = (controls) => {
    // a label that is told of for its field stands for that, and for any other label of it
    const known = new Set(controls.flatMap((element) => element.localName === "label" && element.control ? [element, element.control] : [element])), around = new Set(), hints = [];
    const surround = (element) => { for (let at = up(element); at !== null && !around.has(at); at = up(at)) around.add(at); };
    controls.forEach(surround);
    // each with whether the hand that it has is that of what it stands in; the next one is the last
    const next = [], into = (element, handed) => { for (const { children = [] } of [element, element.shadowRoot ?? {}]) for (let at = children.length - 1; at >= 0; at -= 1) next.push([children[at], handed]); };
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
      if (named && !around.has(element) && (!known.has(element.control) || (element.matches(${JSON.stringify(ACTS)}) && !controls.includes(element.control))) && !dead.has(element)) hints.push(element);
    }
    hints.forEach(surround);
    return hints.filter((element) => !around.has(element));
  };
`;

/**
 * The `controls` under the root. A file field, checkbox or radio button that no click reaches, as a page has one that it draws a label of its own for, is told of by
 * that label: a click there does what one on the field would. `dead` is what no click works on. It needs `shown`, `drawn`, `handsOn`
 * and the signs of a hint.
 */
export const FOUND = (maxElements: number, itself = "[]"): string => String.raw`
  // whether a click on its middle can come to it once it is scrolled there, as far as that can be told without doing so
  const reaches = (element) => {
    if (!shown(element) || (element.localName !== "label" && getComputedStyle(element).pointerEvents === "none")) return false;
    const box = element.getBoundingClientRect();
    let x = box.left + box.width / 2, y = box.top + box.height / 2, place = box;
    if (box.width < 2 || box.height < 2) return false;
    for (let at = element; at !== null; at = up(at)) {
      const style = getComputedStyle(at), [top, right, bottom, left] = (/^rect\((.*)\)$/.exec(style.clip)?.[1] ?? "").split(/[\s,]+/).map(parseFloat);
      if (/absolute|fixed/.test(style.position) && (right - left < 2 || bottom - top < 2)) return false;
      if (/^(?:inset\((?:[5-9]\d|\d{3,})(?:\.\d+)?%|circle\(0(?:px|%)?[\s)])/.test(style.clipPath)) return false;
      if (at !== element) {
        const around = at.getBoundingClientRect();
        if ((/hidden|clip/.test(style.overflowX) && around.width < 2) || (/hidden|clip/.test(style.overflowY) && around.height < 2)) return false;
        x += at.scrollLeft;
        y += at.scrollTop;
        // what can be scrolled within this comes to where this is
        if (/auto|scroll|hidden/.test(style.overflowX + style.overflowY) && (at.scrollWidth > at.clientWidth || at.scrollHeight > at.clientHeight)) place = around;
      }
      // the page scrolls nothing that is fixed, as a drawer that is closed beside it
      if (style.position === "fixed") return place.right > 0 && place.left < innerWidth && place.bottom > 0 && place.top < innerHeight;
    }
    // what stands before the beginning of the page is scrolled to by nobody; of what begins there, a part is in view
    return x + box.width / 2 > 0 && y + box.height / 2 > 0;
  };
  const FIRST = ${JSON.stringify(CONTROLS[0])}, ANY = ${JSON.stringify(CONTROLS.join(", "))}, every = [...${itself}, ...all(root, ANY)];
  const listed = new Set(every.filter((element) => element.matches(FIRST) ? shown(element) : drawn(element)));
  const until = Date.now() + ${MOST_MEETING_MS};
  /**
   * What of the group a click on the middle of that one meets, which is scrolled to the middle of all that it stands in before: null
   * where only that can tell, and false where something else is met, or nothing.
   */
  const meets = (element, group) => {
    if (Date.now() > until) return null;
    const box = element.getBoundingClientRect(), from = [box.left + box.width / 2, box.top + box.height / 2], movers = [];
    let [x, y] = from, isFixed = false, position = "static", isCut = false, pageMoves = false;
    const hit = (x, y) => x < 0 || y < 0 || x >= innerWidth || y >= innerHeight ? null : over(x, y), own = (top) => group.some((one) => one.contains(top));
    const within = (value, least, most) => Math.min(Math.max(value, least), most);
    const scrolls = (at, style, left, top, width, height) => {
      const across = Math.max(0, at.scrollWidth - width), down = Math.max(0, at.scrollHeight - height), least = style.direction === "rtl" ? -across : 0;
      const dx = within(x - left - width / 2, least - at.scrollLeft, least + across - at.scrollLeft), dy = within(y - top - height / 2, -at.scrollTop, down - at.scrollTop);
      x -= dx;
      y -= dy;
      return Math.abs(dx) >= 1 || Math.abs(dy) >= 1;
    };
    const stays = (top) => { for (let at = top; at !== null; at = at.parentElement) if (/fixed|sticky/.test(getComputedStyle(at).position)) return true; return false; };
    const page = document.scrollingElement ?? document.documentElement, cuts = /auto|scroll|hidden|clip/, whole = getComputedStyle(document.documentElement);
    for (let at = element; at !== null && at !== document.documentElement; at = up(at)) {
      const style = getComputedStyle(at), holds = style.position !== "static" || (style.transform ?? "none") !== "none";
      if (at !== element) {
        // one that is placed by something further out is not cut off by this
        if (position === "absolute" && !holds) continue;
        // what the body says of that is said of the page
        if (cuts.test(style.overflowX + style.overflowY) && (at !== document.body || cuts.test(whole.overflowX + whole.overflowY))) {
          const around = at.getBoundingClientRect();
          if (/auto|scroll|hidden/.test(style.overflowX + style.overflowY) && scrolls(at, style, around.left + at.clientLeft, around.top + at.clientTop, at.clientWidth, at.clientHeight)) movers.push(at);
          if ((cuts.test(style.overflowX) && (x < around.left || x > around.right)) || (cuts.test(style.overflowY) && (y < around.top || y > around.bottom))) isCut = true;
        }
      }
      position = style.position;
      if (position === "fixed") { isFixed = true; break; }
    }
    if (!isFixed) pageMoves = scrolls(page, whole, 0, 0, innerWidth, innerHeight);
    if (isCut || Math.abs(x - innerWidth / 2) >= (innerWidth + box.width) / 2 || Math.abs(y - innerHeight / 2) >= (innerHeight + box.height) / 2) return false;
    const now = hit(...from), then = hit(within(x, 0, innerWidth - 1), within(y, 0, innerHeight - 1));
    if (movers.length === 0 && !pageMoves) return then !== null && own(then) ? then : false;
    // what lies over it now comes along with it, or lies there, too, where it comes to: but for what it stands in, which is met where it is cut off
    if (now !== null && !own(now) && ((movers.every((one) => one.contains(now)) && !stays(now)) || (!now.contains(element) && document.elementsFromPoint(within(x, 0, innerWidth - 1), within(y, 0, innerHeight - 1)).includes(now)))) return false;
    // what lies over the box that it is scrolled in stays there
    if (!pageMoves && then !== null && !own(then) && !then.contains(element) && !movers.some((one) => one.contains(then))) return false;
    return now !== null && own(now) ? now : null;
  };
  // what in that label may do another thing than the label, whether it has a name or can be seen. What only looks like a button and has no words but those of the label is its face
  const othersIn = (label, field) => [...label.querySelectorAll("*")].filter((one) => {
    if (one === field) return false;
    if (listed.has(one)) return true;
    const acts = one.matches(${JSON.stringify(`a, ${ACTS}`)});
    if ((!acts && one.parentElement.closest("svg")) || !shown(one)) return false;
    const style = getComputedStyle(one);
    if (acts || signed(one, style)) return acts || nameOf(one) !== nameOf(label);
    return hand(style) && !hand(getComputedStyle(one.parentElement)) && !one.matches(LIST) && !["", nameOf(label)].includes(nameOf(one));
  });
  // whether a selector of it is short enough to act by: it is written only where it may not be, as that asks for all that stands beside each
  const isNamed = (element) => {
    let most = 0;
    for (let at = element; at !== null; at = at.parentElement) most += at.localName.length + 24;
    return most <= ${MAX_SELECTOR} || selectorOf(element).length <= ${MAX_SELECTOR};
  };
  // a label under the root may be of a field elsewhere, which is not told of itself
  const fields = new Set([...every, ...[root, ...all(root, "label")].map((element) => element.localName === "label" ? element.control : null)]), dead = new Set();
  // looked up once: each field would look through the whole page for its own
  const labelsOf = new Map();
  if ([...fields].some(isPressed)) for (const label of all(document, "label")) if (label.control) labelsOf.set(label.control, [...labelsOf.get(label.control) ?? [], label]);
  const found = new Set();
  let asked = 0;
  const standsFor = (field) => {
    const its = listed.has(field) ? [field] : [];
    const labels = labelsOf.get(field);
    // each one that is asked about costs a look at all that is drawn around it: none is once as many are found as may be told of
    if (!labels || !isPressed(field) || found.size >= ${maxElements} || asked >= ${MOST_PRESSED}) return its;
    asked += 1;
    const group = [field, ...labels], reached = reaches(field), clear = !drawn(field);
    // a page may draw another one over it, or lay it over that while nobody sees it: what is met there tells
    const top = reached && meets(field, group);
    if (reached && (top === field || (!clear && !top))) return its;
    let covered = false;
    const met = new Map(), fit = labels.filter((label) => {
      if (!root.contains(label) || !drawn(label)) return false;
      const at = reaches(label) && meets(label, group), others = othersIn(label, field), box = label.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
      const hears = (one) => getComputedStyle(one).pointerEvents !== "none";
      const works = at === null ? hears(label) || [...label.querySelectorAll("*")].some(hears) : at && (label.contains(at) || handsOn(label, at));
      const stolen = others.some((other) => {
        const its = other.getBoundingClientRect();
        return at ? other.contains(at) : hears(other) && its.left <= x && x <= its.right && its.top <= y && y <= its.bottom;
      });
      if (!works || stolen) {
        covered = true;
        dead.add(label);
      }
      met.set(label, at);
      // what is transparent is told of to nobody: it is in the way only where it takes the click
      return works && !stolen && !others.some(drawn) && nameOf(label) !== "" && isNamed(label);
    });
    // of several one stands for all: one that is a control by itself, and one that is sure to be met. Where none is sure, each may be the one that works
    const own = fit.filter((label) => listed.has(label)), sure = own.find((label) => met.get(label)) ?? fit.find((label) => met.get(label));
    // but one that does something of its own is no other's double
    if (sure) return [sure, ...fit.filter((label) => label.matches(${JSON.stringify(ACTS)}))];
    const some = own.length > 0 ? fit.filter((label) => listed.has(label) || label.matches(${JSON.stringify(ACTS)})) : fit;
    // the field itself is of use where it may be met, or its own label hands the click on; or where nobody knows of any that is covered
    const may = reached ? top === null || (top ? !clear || handsOn(field, top) : false) : !covered;
    if (!may) dead.add(field);
    return some.length > 0 && (!reached || some.some((label) => label.contains(field))) ? some : [...may ? its : [], ...some];
  };
  const controls = [...new Set([...fields].flatMap((field) => {
    const its = standsFor(field);
    if (its.some((one) => one.localName === "label" || one.matches(FIRST))) its.forEach((one) => found.add(one));
    return its;
  }))];
`;

/**
 * The page's text and the elements that can be clicked or typed into, under `selector` or the whole body. Its `facts` are for
 * whoever is shown that, and no agent's: where that element is, or of the whole page a few boxes of what is in view.
 */
export const readPageScript = script("read", z.tuple([z.nullable(words), count, count]), (selector, maxText, maxElements) => `(() => {
  ${HELPERS}
  ${FACTS}
  let root;
  try { root = ${JSON.stringify(selector)} === null ? document.body : named(${JSON.stringify(selector)}); } catch { root = null; }
  if (root === null) return { error: "not_found" };
  const text = root.innerText ?? "";
  const shown = (element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  // a page may draw a field of its own over a transparent one, which hears the click; what else is transparent is not there for now
  const drawn = (element) => shown(element) && element.checkVisibility({ opacityProperty: true });
  ${HANDS_ON}
  ${HINTS}
  ${FOUND(maxElements)}
  const told = [];
  const tell = (some) => {
    for (const element of some) {
      if (told.length >= ${maxElements}) return;
      const selector = selectorOf(element);
      if (selector.length <= ${MAX_SELECTOR}) told.push([element, selector]);
    }
  };
  // a label that stands for its field has the rank of that
  const ranks = ${JSON.stringify(CONTROLS)}, ranked = ranks.map(() => []);
  for (const element of controls) ranked[Math.max(0, ranks.findIndex((rank) => element.matches(rank)))].push(element);
  ranked.forEach(tell);
  // a hint takes the place of no control
  if (told.length < ${maxElements}) tell(hintsBeside(controls));
  const elements = told.sort(([one], [other]) => one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1).map(([element, selector]) => {
    const found = { selector, tag: element.tagName.toLowerCase(), name: nameOf(element) };
    const role = element.getAttribute("role"), type = element.getAttribute("type");
    if (role !== null) found.role = role;
    if (type !== null) found.type = type;
    if (element.getAttribute("href") !== null) found.href = addressOf(element);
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

/** What stands in a list as the page shows it: an option that it hides nobody can choose. */
export const OPTIONS = String.raw`
  const isShown = (option) => ![option, option.parentElement].some((one) => getComputedStyle(one).display === "none");
  const wordsOf = (text) => text.replace(/\s+/g, " ").trim();
  // all by which one is told from another
  // in two short numbers: a page may have many long ones, and each is kept from a read to the choice
  const saysOf = (option) => {
    let one = 7, other = 11;
    for (const text of [option.value, option.label, option.parentElement?.localName === "optgroup" ? option.parentElement.label : null]) {
      one = Math.imul(one ^ (text === null ? -1 : text.length), 0x9e3779b1);
      for (let at = 0; at < (text ?? "").length; at += 1) {
        one = Math.imul(one ^ text.charCodeAt(at), 0x01000193);
        other = Math.imul(other + text.charCodeAt(at), 0x5bd1e995) ^ (other >>> 13);
      }
    }
    return one + ":" + other;
  };
`;
/** So many times is looked whether what moves has come to rest, each time once it was drawn anew. */
const MOST_MOVES = 40;
/**
 * Where an element can be pressed, once it is brought into view, or why it cannot. All targets go by this, a node of the accessibility tree
 * too. What stands around it has REACHES, and is to `await` it.
 */
const REACHES = `${HELPERS} ${FACTS} ${HANDS_ON}`;
const POINTS = `
  if (!element || !element.isConnected || element.nodeType !== 1) return { error: "not_found" };
  const before = element.getBoundingClientRect();
  element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  let box = element.getBoundingClientRect();
  if (!box.width || !box.height || getComputedStyle(element).visibility === "hidden") return { error: "hidden", facts: factsOf(element) };
  // what is on its way still is pressed where it comes to rest, as a drawer that slides in. What never does is pressed where it is
  const within = new Set();
  for (let at = element; at; at = up(at)) within.add(at);
  const moves = () => [document, element.getRootNode()].some((root) => root.getAnimations?.().some((one) => one.playState === "running" && within.has(one.effect?.target)));
  for (let left = ${MOST_MOVES}; left > 0 && moves(); left -= 1) {
    await new Promise((resolve) => { requestAnimationFrame(resolve); setTimeout(resolve, 100); });
    const was = box;
    box = element.getBoundingClientRect();
    if (["left", "top", "width", "height"].every((side) => was[side] === box[side])) break;
  }
  const facts = { ...factsOf(element), moved: Math.abs(before.top - box.top) >= 1 || Math.abs(before.left - box.left) >= 1 || undefined };
  const meets = ([x, y]) => {
    for (let at = element; at; ) {
      const root = at.getRootNode(), top = root.elementFromPoint(x, y);
      // a click on what lets them through is for what it stands in
      if (!top || (top !== at && !at.contains(top) && !handsOn(at, top) && !(top.contains(at) && getComputedStyle(at).pointerEvents === "none"))) return false;
      at = root.host;
    }
    return true;
  };
  // the middle of a link that goes on in the next line may be none of it, and something may lie over a part of it alone
  const parts = [box, ...element.getClientRects?.() ?? []].slice(0, 4).filter(({ width, height }) => width > 0 && height > 0);
  const spots = [[2, 2], [4, 2], [4 / 3, 2], [2, 4], [2, 4 / 3]].flatMap(([across, down]) => parts.map(({ left, top, width, height }) => [Math.min(Math.max(left + width / across, 0), innerWidth - 1), Math.min(Math.max(top + height / down, 0), innerHeight - 1)]));
  // no click does anything on one that is disabled, whatever lies over it. The mouse may stand there, which often says why
  const isOff = element.matches(":disabled") || element.getAttribute("aria-disabled") === "true", spot = spots.find(meets) ?? (isOff ? spots[0] : undefined);
  if (!spot) return { error: "covered", facts };
  const [x, y] = spot;
`, POINT = `return { x, y, name: facts.name ?? "", facts, ...isOff && { disabled: true } };`, AT_ELEMENT = `${POINTS} ${POINT}`;
export { AT_ELEMENT, REACHES };
const bySelector = (selector: string) => `
  let element;
  try { element = named(${JSON.stringify(selector)}); } catch { return { error: "not_found" }; }
`;
const byRef = (ref: string, snapshotId: string, documentId: string) => `
  const state = globalThis.__ovisBrowserRefs;
  if (!state || state.document !== ${JSON.stringify(documentId)} || (${JSON.stringify(snapshotId)} !== "" && state.snapshot !== ${JSON.stringify(snapshotId)})) return { error: "stale" };
  const element = state.elements.get(${JSON.stringify(ref)});
`;

export const findElementScript = script("find", z.tuple([words]), (selector) =>
  `(async () => { ${REACHES} ${bySelector(selector)} ${AT_ELEMENT} })()`);
export const findRefElementScript = script("find-ref", z.tuple([refWords, refWords, refWords]), (ref, snapshotId, documentId) =>
  `(async () => { ${REACHES} ${byRef(ref, snapshotId, documentId)} ${AT_ELEMENT} })()`);
/**
 * What an Ovis before this one asks for a choice, which an extension may be newer than: it goes on as it did there. This one chooses by
 * `findListScript` and `selectScript`.
 */
const chosenAsBefore = (value: string) => `
  if (element.localName !== "select" || element.matches(":disabled")) return { error: "not_select", facts };
  const option = [...element.options].find((one) => one.value === ${JSON.stringify(value)} && !one.matches(":disabled"));
  if (!option) return { error: "no_option", facts };
  if (!option.selected || element.selectedOptions.length !== 1) {
    element.selectedIndex = option.index;
    for (const type of ["input", "change"]) element.dispatchEvent(new Event(type, { bubbles: true, composed: type === "input" }));
  }
`;
const atElement = (value: string | null): string => value === null ? AT_ELEMENT : `${POINTS} ${chosenAsBefore(value)} ${POINT}`;
/** The same for a node of the accessibility tree. `value`: of the option that an Ovis before chooses there. */
export const axElementScript = script("ax-element", z.tuple([z.nullable(words)]), (value) => `async function () { ${REACHES} const element = this; ${atElement(value)} }`);
script("select-option", z.tuple([z.nullable(words), refWords, refWords, refWords, words]), (selector, ref, snapshotId, documentId, value) =>
  `(async () => { ${REACHES} ${selector === null ? byRef(ref, snapshotId, documentId) : bySelector(selector)} ${atElement(value)} })()`);

/** Why nobody could choose from a list just now, once it is brought into view: nothing where somebody could. */
const USABLE = String.raw`
  const whyNot = (list) => {
    if (!list.isConnected) return "not_found";
    list.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const box = list.getBoundingClientRect();
    if (box.width === 0 || box.height === 0 || getComputedStyle(list).visibility !== "visible") return "hidden";
    if (list.matches(":disabled")) return "disabled";
    for (let at = list; at; ) {
      const root = at.getRootNode(), top = root.elementFromPoint(Math.min(Math.max(box.left + box.width / 2, 0), innerWidth - 1), Math.min(Math.max(box.top + box.height / 2, 0), innerHeight - 1));
      if (!top || (top !== at && !at.contains(top))) return "covered";
      at = root.host;
    }
    return undefined;
  };
`;
const FOUND_LIST = `
  if (!list?.isConnected) return { error: "not_found" };
  if (list.localName !== "select") return { error: "not_select", facts: factsOf(list) };
  const before = list.getBoundingClientRect(), error = whyNot(list), box = list.getBoundingClientRect();
  const facts = { ...factsOf(list), moved: Math.abs(before.top - box.top) >= 1 || Math.abs(before.left - box.left) >= 1 || undefined };
  if (error) return { error, facts };
  globalThis.__ovisList = { list, root: list.getRootNode(), told, path: selectorOf(list), label: labelOf(list) };
  list.focus({ preventScroll: true });
  // where it is, in what it stands in
  return { name: labelOf(list), facts, x: Math.min(Math.max(box.left + box.width / 2, 0), innerWidth - 1), y: Math.min(Math.max(box.top + box.height / 2, 0), innerHeight - 1) };
`;
/**
 * Gives the keyboard to the `<select>` that a selector names, or a ref of the latest read with its snapshot and document, for `selectScript`.
 * That is asked by itself: a page may fill the list as it gets the keyboard, or open a dialog, and this ends only once somebody has answered.
 */
export const findListScript = script("find-list", z.tuple([z.union([z.tuple([words]), z.tuple([refWords, refWords, refWords])])]), (target) => `(() => {
  ${HELPERS}
  ${FACTS}
  ${OPTIONS}
  ${USABLE}
  const [name, snapshot, its] = ${JSON.stringify(target)};
  globalThis.__ovisList = undefined;
  let list, told;
  if (its === undefined) {
    try { list = named(name); } catch { list = null; }
    // its index is of the latest read too, where that had this list
    told = globalThis.__ovisBrowserRefs?.told.get(list);
  } else {
    const state = globalThis.__ovisBrowserRefs;
    if (!state || state.document !== its || (snapshot !== "" && state.snapshot !== snapshot)) return { error: "stale" };
    list = state.elements.get(name);
    told = state.told.get(list);
  }
  ${FOUND_LIST}
})()`);
/** The same for a list that the accessibility tree has. */
export const axListScript = same("find-list-node", `function () {
  ${HELPERS}
  ${FACTS}
  ${OPTIONS}
  ${USABLE}
  const list = this, told = undefined;
  globalThis.__ovisList = undefined;
  ${FOUND_LIST}
}`);

const choice = z.union([z.strictObject({ value: z.string().check(z.maxLength(MAX_OPTION)) }), z.strictObject({ label: z.string().check(z.maxLength(MAX_OPTION)) }), z.strictObject({ index: count })]);
/**
 * Chooses an option of the list that was found last. No menu opens for it: on a Mac that is one of the system, which hears no key of the
 * DevTools Protocol. All of it is one turn of the page, so what was looked at is what is chosen from. It runs in Ovis's own world, where
 * the page has put nothing in the place of what sets an option, and the page hears of it as of a person's choice. Whether it keeps that
 * `keptScript` says. An index names the option that the
 * latest read found there, in that very element: none that has come in its place, and none of a list that this read did not have.
 */
export const selectScript = script("select", z.tuple([choice]), (option) => `(() => {
  ${OPTIONS}
  ${USABLE}
  const { list, root, told, path, label: called } = globalThis.__ovisList ?? {}, wanted = ${JSON.stringify(option)};
  globalThis.__ovisList = globalThis.__ovisChosen = undefined;
  if (!list) return { error: "not_found" };
  const error = whyNot(list);
  if (error) return { error };
  // a Mac may write the same Korean in other letters than the page
  const same = (text) => wordsOf(text.normalize("NFC")), label = wanted.label === undefined ? undefined : same(wanted.label), all = [...list.options];
  if (wanted.index !== undefined && (!told || (all[wanted.index] && saysOf(all[wanted.index])) !== told.get(wanted.index))) return { error: "changed" };
  const found = all.filter((one, index) => (label !== undefined ? same(one.label) === label : wanted.value !== undefined ? one.value === wanted.value : index === wanted.index) && isShown(one));
  if (found.length !== 1) return { error: found.length === 0 ? "no_option" : "ambiguous" };
  const [option] = found, others = all.filter((one) => one.selected && one !== option);
  if (option.matches(":disabled")) return { error: "option_disabled" };
  globalThis.__ovisChosen = { list, option, root, path, called, id: list.id, name: list.name, value: option.value, says: saysOf(option) };
  if (option.selected && others.length === 0) return {};
  if (list.multiple) for (const one of others) one.selected = false;
  option.selected = true;
  for (const type of ["input", "change"]) list.dispatchEvent(new Event(type, { bubbles: true, composed: type === "input" }));
  return {};
})()`);

/** So long a page has to put back what was chosen. */
const SETTLES_MS = 50;
/**
 * Whether the page has kept what `selectScript` chose last, and that alone, once it has drawn itself anew: React puts another option back
 * as it hears of the choice, Vue a moment later. It is asked by itself: a page that goes elsewhere for the choice answers no more, and has
 * taken it. Where the list is another element by then it is known by its ID, or by its name, and
 * where those are of several or it has none by its place and what the page calls it. One that is gone says nothing.
 */
export const keptScript = same("kept", `(async () => {
  ${HELPERS}
  ${FACTS}
  ${OPTIONS}
  const chosen = globalThis.__ovisChosen;
  globalThis.__ovisChosen = undefined;
  if (!chosen) return true;
  await new Promise((resolve) => { setTimeout(resolve, ${SETTLES_MS}); });
  let { list, option, root, path, called, id, name, value, says } = chosen;
  if (!list.isConnected) {
    const those = [...root.querySelectorAll("select")].filter((one) => id ? one.id === id : name ? one.name === name : !one.id && !one.name && labelOf(one) === called);
    list = (id || name) && those.length === 1 ? those[0] : those.find((one) => one === root.querySelector(path));
    if (!list) return true;
  }
  const now = [...list.options].filter((one) => one.selected);
  return now.length === 1 && (option.isConnected && list.contains(option) ? now[0] === option && option.value === value : saysOf(now[0]) === says);
})()`);

/** The `facts` of what has the keyboard, null where nothing has it. */
export const focusedScript = same("focused", `(() => {
  ${HELPERS}
  ${FACTS}
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element === null || element === document.body ? null : factsOf(element);
})()`);

/**
 * Marks that text where it ends at the caret of the field that has the keyboard, so that what is written next takes its place. Nothing where
 * something else stands there, or where the field is in a frame of another site.
 */
export const overScript = script("over", z.tuple([words]), (text) => `(() => {
  const text = ${JSON.stringify(text)};
  let view = window, at = document.activeElement;
  for (;;) {
    if (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    else if (at?.localName === "iframe" || at?.localName === "frame") {
      if (!at.contentDocument) return;
      view = at.contentWindow;
      at = view.document.activeElement;
    } else break;
  }
  if (at?.localName === "input" || at?.localName === "textarea") {
    // one of a kind without a caret, as for a number, says null
    const to = at.selectionStart;
    if (to !== null && to === at.selectionEnd && at.value.slice(0, to).endsWith(text)) at.setSelectionRange(to - text.length, to);
    return;
  }
  const marks = view.getSelection();
  if (!at?.isContentEditable || !marks?.isCollapsed) return;
  const { focusNode, focusOffset } = marks;
  for (let left = [...text].length; left > 0; left--) marks.modify("extend", "backward", "character");
  if (marks.toString() !== text) marks.collapse(focusNode, focusOffset);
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

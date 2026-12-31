/**
 * An HTML file of a PC as the page it is. An agent wrote it, or it came with a repository, so nobody knows what it does. It
 * is drawn in a frame inside a frame: Ovis has the outer one, whose document stands here and which whoever hands out the
 * client serves, a PC as `/v1/page`, and app.ovis.sh and the phone apps as a part of `/s/<id>/~render`, which draws the pages
 * of today's screens too (scripts/shell-build.ts). Ovis posts the page to it, `{ type: "ovis-page", html, scripts }`, and it
 * draws that in the inner one, which has no scripts until somebody asks for them. What holds the page:
 *
 * - `sandbox`: neither frame has an origin, so nothing of Ovis, its cookies, what it keeps on the device and what a PC
 *   answers to it can be read; no form, window, download or dialog, and the window it stands in goes nowhere.
 * - `NOWHERE`: the page may fetch nothing, from this PC or from anywhere, but for its own films that are too large to be put
 *   into it: the PC makes up an address in `FILMS` for each, which plays for nobody else, and no script can read what comes.
 *   The inner frame has the policy of the outer one, and as that one frames nothing, the page cannot leave for an address
 *   either: an answer to it would carry cookies.
 * - `Connection-Allowlist`: what no policy covers. For a hint such as `<link rel=prerender>` Chrome asks an address all the same,
 *   and for `<link rel=preconnect>` it connects to one, as Safari does.
 * - `GUARD`: what no sandbox takes away. `history.back()` moves the whole window in Safari, and WebRTC sends without asking
 *   any policy. A page may be written into another of its own in many ways, and each would have a new `history`; so by a
 *   second policy a script begins only with a word made up for this one page. The guard has it and gives it to the page's
 *   scripts, and no script of the page finds out what it is: they stand where nothing of the page leads. (`strict-dynamic` is made for this, but where a policy has it
 *   Safari lets a page import and preload from any address.)
 *
 * One thing is open: only Chromium from 152 on heeds `Connection-Allowlist`. In Safari a page whose scripts run can have the
 * browser connect to a server whose name is made of what it read, again and again, and so send out all of itself and of what
 * the PC put into it. No header and no policy ends that there; Firefox was not measured. Whoever is to run its scripts is
 * told so first (apps/web/client/box/page.tsx). With its scripts off a page can tell somebody only that it was opened.
 */

/** Runs first in a page with scripts, takes those things away and then begins what the page has: its scripts in their order, and what its attributes say (`onclick`), which the policy lets nobody else do. */
const GUARD = `(() => {
  "use strict";
  const own = document.currentScript, { nonce } = own, define = Object.defineProperty, fixed = (from, name, value) => { try { define(from, name, { value, writable: false, configurable: false }); } catch { } };
  // the policy that names the word stands before this
  own.previousElementSibling.remove();
  own.remove();
  for (const name of ["back", "forward", "go"]) fixed(History.prototype, name, () => { });
  if (window.Navigation) for (const name of ["back", "forward", "traverseTo"]) fixed(Navigation.prototype, name, () => { });
  for (const name of ["navigation", "RTCPeerConnection", "webkitRTCPeerConnection", "ReportingObserver"]) fixed(window, name);
  // whoever is refused something is told by which policy, word for word
  fixed(SecurityPolicyViolationEvent.prototype, "originalPolicy", "");
  const wire = (one, name) => {
    if (!name.startsWith("on") || !(name in one)) return;
    try {
      // the names that a browser has at hand there: those of the document, of the form it is in and its own
      const does = one.hasAttribute(name) ? new Function("event", one instanceof SVGElement ? "evt" : "event", "with (document) with (arguments[2]) with (this) {" + one.getAttribute(name) + "\\n}") : null;
      one[name] = does && function (event) { return does.call(this, event, event, one.form ?? {}); };
    } catch (error) { console.error(error); }
  };
  const all = (node) => { if (node.querySelectorAll) for (const one of [node, ...node.querySelectorAll("*")]) if (one.getAttributeNames) for (const name of one.getAttributeNames()) wire(one, name); };
  const news = new MutationObserver((news) => { for (const { target, attributeName, addedNodes } of news) if (attributeName) wire(target, attributeName); else addedNodes.forEach(all); });
  const watch = (root) => { all(root); news.observe(root, { subtree: true, childList: true, attributes: true }); };
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (how) { const root = attach.call(this, how); watch(root); return root; };
  // what came, or did not, before its \`onload\` or \`onerror\` could be heard
  const early = new Map(), hears = ({ target, type }) => { early.set(target, type); };
  for (const type of ["load", "error"]) document.addEventListener(type, hears, true);
  /** null for one that stands elsewhere, which nobody brings. */
  const codeOf = (script) => {
    if (!script.hasAttribute("src")) return script.textContent;
    const [, type, code] = /^data:([^,]*),(.*)$/s.exec(script.src) ?? [];
    return code === undefined ? null : /;base64$/i.test(type) ? new TextDecoder().decode(Uint8Array.from(atob(code), (sign) => sign.charCodeAt(0))) : decodeURIComponent(code);
  };
  const isLate = (script) => script.hasAttribute("src") && script.defer && !script.async && script.type !== "module";
  const gives = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(HTMLElement.prototype, "nonce").set);
  /** One that begins in the place of \`script\`, which was refused as it came and stays where it is; \`end\` is what that hears of it. */
  const twin = (script) => {
    const other = document.createElement("script");
    let code = null;
    // no more of its attributes than say what kind it is: by a \`part\`, for one, the page's styles would reach it
    for (const name of ["type", "language", "nomodule"]) if (script.hasAttribute(name)) other.setAttribute(name, script.getAttribute(name));
    try { code = codeOf(script); } catch (error) { console.error(error); }
    other.textContent = code;
    // made here, a module would begin whenever it is ready, and not after the one before it
    other.async = script.async;
    // where one is drawn, the mouse and the keyboard lead to it, through a closed shadow too. Said by itself no policy of the page refuses it, and no style of the page is above it
    other.style.setProperty("display", "none", "important");
    gives(other, nonce);
    const isModule = other.type === "module";
    return { other, as: isModule ? null : script, end: !isModule && script.hasAttribute("src") ? new Event(code === null ? "error" : "load") : null };
  };
  // the parser is through by then: a page that writes itself on as it comes would begin anew with every word
  let current = null;
  const write = document.write, on = (end) => function (...texts) {
    if (current) current.insertAdjacentHTML("beforebegin", texts.join("") + end); else write.call(document, ...texts, end);
  };
  const put = Function.prototype.call.bind(Node.prototype.appendChild), tell = Function.prototype.call.bind(EventTarget.prototype.dispatchEvent);
  // a page asks for its state to know what stands there already, and waits to be told that all does: that is so once its scripts have begun, the modules too, which begin when they are ready
  let state = "loading", waits = false;
  const held = [];
  define(document, "readyState", { get: () => state, configurable: true });
  for (const type of ["DOMContentLoaded", "readystatechange", "load"]) addEventListener(type, (event) => { if (waits && event.isTrusted) { event.stopImmediatePropagation(); held.push(type); } }, true);
  const isThere = () => {
    waits = false;
    delete document.readyState;
    for (const type of held) tell(type === "load" ? window : document, new Event(type, { bubbles: type === "DOMContentLoaded" }));
  };
  addEventListener("ovis-begun", isThere, { once: true });
  document.addEventListener("readystatechange", () => {
    define(document, "currentScript", { get: () => current, configurable: true });
    document.write = on("");
    document.writeln = on("\\n");
    watch(document);
    for (const type of ["load", "error"]) document.removeEventListener(type, hears, true);
    // all of them have the word before the first begins. From then on none of them is shown to anything the page may have changed, not even to be asked for its type
    const scripts = [...document.querySelectorAll("script")], first = scripts.filter((script) => !isLate(script)), twins = [...first, ...scripts.filter(isLate)].map(twin), last = document.createElement("script"), place = document.createElement("span"), hidden = attach.call(place, { mode: "closed" });
    // that they were refused is not for the page: they do begin
    addEventListener("error", (event) => { if (event.isTrusted && scripts.includes(event.target)) event.stopImmediatePropagation(); }, true);
    waits = twins.some(({ as }) => !as);
    Object.assign(last, { type: "module", async: false, textContent: "dispatchEvent(new Event('ovis-begun'))" });
    last.style.setProperty("display", "none", "important");
    gives(last, nonce);
    put(document.documentElement, place);
    const begin = (from, to) => {
      for (let i = from; i < to; i++) {
        const { other, as, end } = twins[i];
        current = as;
        put(hidden, other);
        // it has begun, and needs the word no more
        gives(other, "");
        current = null;
        if (end) tell(as, end);
      }
    };
    begin(0, first.length);
    state = "interactive";
    tell(document, new Event("readystatechange"));
    begin(first.length, twins.length);
    for (const [one, type] of early) if (!scripts.includes(one) && one.hasAttribute("on" + type)) tell(one, new Event(type));
    if (waits) put(hidden, last); else isThere();
    gives(last, "");
    place.remove();
  }, { once: true });
})();`;

/** Where a PC has the films of pages (apps/host/services/files/file-page.ts), each at an address for one drawing of one page. */
export const FILMS = "/api/fs/page-media/";
/** No line of it names an address, not even `data:` for a script: the guard takes the code out of those. Only the document of a PC has that of its films besides. */
const NOWHERE = [
  "default-src 'none'", "script-src 'unsafe-inline' 'unsafe-eval'", "worker-src 'none'", "style-src 'unsafe-inline' data:", "img-src data: blob:", "media-src data: blob:", "font-src data:", "base-uri about:", "form-action 'none'",
].join("; ");
/**
 * The outer document's own lines. It takes one page, from Ovis alone. The base of the page's address is its own document, so
 * that a link to a heading leads there. Asked with `ovis-pressed`, it says on the port that came with it whether somebody
 * pressed something in the page just now, which only a person can.
 */
const drawsUnder = (policy: string): string => `(() => {
  let drawn = false;
  addEventListener("message", ({ source, data, ports: [port] }) => {
    if (source !== parent) return;
    if (data?.type === "ovis-pressed") return port?.postMessage(navigator.userActivation?.isActive ?? true);
    if (drawn || data?.type !== "ovis-page" || typeof data.html !== "string") return;
    drawn = true;
    // said here too, whatever this document came with. The page has it from this one
    const policy = document.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = ${policy};
    document.head.append(policy);
    const page = document.createElement("iframe"), scripts = data.scripts === true, word = Array.from(crypto.getRandomValues(new Uint32Array(5)), String).join("");
    page.setAttribute("sandbox", scripts ? "allow-scripts" : "");
    page.srcdoc = '<!doctype html><base href="about:srcdoc">' + (scripts ? '<meta http-equiv="Content-Security-Policy" content="script-src \\'nonce-' + word + '\\' \\'unsafe-eval\\'"><script nonce="' + word + '">' + ${JSON.stringify(GUARD)} + "</" + "script>" : "") + data.html;
    page.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
    // whoever stood on "Run scripts" with the keyboard goes on in the page
    page.onload = () => { if (document.hasFocus()) page.focus(); };
    document.body.replaceChildren(page);
  });
})();`;

/** Those of app.ovis.sh and the phone apps, from where a page reaches no film of its PC. */
export const PAGE_DRAWS = drawsUnder(JSON.stringify(NOWHERE));

/** The outer document, as a PC has it. */
export const PAGE_HOST = `<!doctype html><html><head><meta charset="utf-8"><title>Ovis</title></head><body><script>${drawsUnder(`${JSON.stringify(NOWHERE)}.replace("media-src", "media-src " + location.origin + "${FILMS}")`)}</script></body></html>`;
/** What it is sent with, and nothing else ever: a policy, and beside it whereto Chrome from 152 on opens a connection, for whatever reason. `films`: the address of that folder for whoever asks, null where they cannot reach it. */
export function pageHeaders(films: string | null): Record<"content-security-policy" | "connection-allowlist", string> {
  // one that a policy cannot name, as `http://[::1]/`, would leave both without effect
  const at = films !== null && /^https?:\/\/[a-z\d.-]+(?::\d+)?\/[a-z/-]+\/$/i.test(films) ? films : null;
  return { "content-security-policy": `sandbox allow-scripts; ${at ? NOWHERE.replace("media-src", `media-src ${at}`) : NOWHERE}; frame-ancestors 'self'`, "connection-allowlist": at ? `("${at}*")` : "()" };
}

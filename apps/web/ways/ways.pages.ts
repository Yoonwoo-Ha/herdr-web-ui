import { deepEqual, doesNotMatch, equal, ok } from "node:assert/strict";
import type { FrameLocator, Locator, Page } from "playwright-core";
import { FILMS } from "../../../packages/wire/page.ts";
import type { Way } from "./run.ts";
import type { ScriptedPc } from "./server.ts";
import { box, gone, see, until, type Ways } from "./ways.ts";

/** An HTML file of a PC, drawn as the page it is: what it shows, and what it cannot do. */
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC", REPORT = "/home/me/shop/out/report.html", AT = "/pane/pay/file/out%2Freport.html";
/** The page itself stands in a document of Ovis's own. */
const inside = (page: Page): FrameLocator => page.frameLocator("iframe").frameLocator("iframe");
const has = (pc: ScriptedPc, html: string, drawn = html): void => { pc.files.set(REPORT, html); pc.drawn.set(REPORT, drawn); };
/** As somebody comes to it on a PC: by the agent's own word of it, and it stands beside what was said. */
async function beside({ page, pc, open }: Way): Promise<void> {
  pc.gone("question:q1");
  pc.change("pay", { status: "idle" });
  pc.writes("pay", "The report is in `out/report.html`.");
  await open();
  await page.getByRole("link", { name: "out/report.html" }).click();
}
/** A sound of so many seconds, 16,000 bytes for each. */
function sound(seconds: number): Uint8Array<ArrayBuffer> {
  const bytes = Buffer.alloc(44 + seconds * 16_000);
  bytes.write("RIFF____WAVEfmt ", "latin1");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  // plain numbers, one channel, 8,000 of 16 bits each second
  for (const [at, size, value] of [[16, 4, 16], [20, 2, 1], [22, 2, 1], [24, 4, 8_000], [28, 4, 16_000], [32, 2, 2], [34, 2, 16], [40, 4, bytes.length - 44]] as const) bytes.writeUIntLE(value, at, size);
  bytes.write("data", 36, "latin1");
  for (let at = 44; at < bytes.length; at += 2) bytes.writeInt16LE(Math.round(Math.sin(at / 10) * 8_000), at);
  return Uint8Array.from(bytes);
}
/** What somebody is told beside "Run scripts" where the browser cannot keep such a page to itself. */
const SENDS = " While they run, this page can send out what is in it and in files of its folder.";
const run = (page: Page): Promise<void> => page.getByRole("button", { name: "Run scripts" }).click();

/** A report as agents write them, with what such pages do by themselves. */
const report = (picture: string, style: string, script: string, late: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Payments</title>${style}<script>const go = () => document.body.append("Early with " + config.title + ". "); document.readyState === "loading" ? addEventListener("DOMContentLoaded", go) : go()</script><style>#late { display: none } .on { color: rgb(0, 128, 0) }</style></head>
<body onload="document.querySelector('#loaded').textContent = 'loaded'"><nav><a href="#far">To the end</a> <a href="https://away.example/" target="_blank">Elsewhere</a></nav>
<h1>Payments</h1><p id="state">as written</p><p id="loaded"></p><button id="tab" onclick="this.className = 'on'; document.querySelector('#late').style.display = 'block'">More</button><p id="late">Shown by a press</p>
${picture}<img id="lost" src="lost.png" onerror="this.alt = 'No picture'"><div id="shadow"></div><form><input id="amount" oninput="total.value = 'Sum ' + value"><output name="total"></output></form><table id="sums"></table><p>Written in <script>document.write("the year " + 2026)</script>.</p>${late}${script}<script src="gone.js" onload="this.id = 'wrong'" onerror="document.body.append('One is gone. ')"></script>
<script>const config = { title: "a title" }; document.querySelector("#state").textContent = "drawn by " + library + (document.currentScript ? " in order" : "");
document.querySelector("#sums").innerHTML = '<tr><td id="cell" onclick="this.textContent = 40 + 2">sum</td></tr>'; addEventListener("DOMContentLoaded", () => document.body.append("Ready. ")); document.querySelector("#shadow").attachShadow({ mode: "open" }).innerHTML = '<button onclick="this.textContent = 40 + 3">In a shadow</button>'</script>
<script type="module">document.body.append("A module too. "); addEventListener("DOMContentLoaded", () => document.body.append("It waited."))</script><div style="height: 3000px"></div><h2 id="far">The end</h2></body></html>`;
const WRITTEN = report('<img src="chart.png" alt="Chart">', '<link rel="stylesheet" href="look.css">', '<script src="lib.js"></script>', '<script defer src="late.js"></script>');
const WHOLE = report(`<img src="${PNG}" alt="Chart">`, `<link rel="stylesheet" href="data:text/css;base64,${btoa("h1 { color: rgb(1, 2, 3) }")}">`, `<script src="data:text/javascript;base64,${btoa('const library = "its library"')}" onload="document.body.append('It has ' + library + '. ')" onerror="document.body.append('Refused. ')"></script>`, `<script defer src="data:text/javascript;base64,${btoa("document.body.append('Late with ' + config.title + '. ')")}"></script>`);

const inSight = (element: Element): boolean => { const { top } = element.getBoundingClientRect(); return top >= 0 && top < innerHeight; };
async function reads({ page, pc }: Way): Promise<void> {
  const it = inside(page), color = (what: string): Promise<string> => it.locator(what).evaluate((element) => getComputedStyle(element).color);
  await see(it.getByRole("heading", { name: "Payments" }));
  // what stands beside it shows, and nothing in it has run
  await until(async () => await color("h1") === "rgb(1, 2, 3)");
  await until(async () => await it.getByRole("img", { name: "Chart" }).evaluate((picture) => (picture as HTMLImageElement).naturalWidth) === 10);
  await see(it.getByText("as written"));
  await it.getByRole("button", { name: "More" }).click();
  equal(await it.getByText("Shown by a press").isVisible(), false);
  const end = it.getByRole("heading", { name: "The end" }), seen = (): Promise<boolean> => end.evaluate(inSight);
  equal(await seen(), false);
  await it.getByRole("link", { name: "To the end" }).click();
  await until(seen);
  // only Chromium keeps such a page from connecting to a server, whose name can say what the page has read
  await see(page.getByText(`Scripts in this page are off.${page.context().browser()!.browserType().name() === "chromium" ? "" : SENDS}`, { exact: true }));
  await run(page);
  await see(it.getByText("drawn by its library in order"));
  await see(it.getByText("the year 2026."));
  // a library that somebody waits for, one that is not there, one that waits for the others, then the modules, and whoever waited for all of it
  await see(it.getByText("It has its library. One is gone. Late with a title. A module too. Early with a title. Ready. It waited."));
  await until(async () => await it.getByAltText("No picture").count() === 1);
  await it.getByRole("button", { name: "In a shadow" }).click();
  await see(it.getByRole("button", { name: "43" }));
  await it.locator("#amount").fill("12");
  await see(it.getByText("Sum 12"));
  equal(await it.locator("#loaded").textContent(), "loaded");
  await it.getByRole("button", { name: "More" }).click();
  await see(it.getByText("Shown by a press"));
  equal(await color("#tab"), "rgb(0, 128, 0)");
  // one that a script has put there
  await it.locator("#cell").click();
  equal(await it.locator("#cell").textContent(), "42");
  await it.getByRole("link", { name: "To the end" }).click();
  await until(seen);
  equal(await page.getByRole("button", { name: "Run scripts" }).count(), 0);
  equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  // the page's own text is what may be edited, not what stands beside it
  doesNotMatch(pc.files.get(REPORT)!, /data:/);
}
/** Its source and back, and both as often as somebody likes. */
async function leads({ page }: Way): Promise<void> {
  const it = inside(page);
  await see(it.getByText("as written"));
  await run(page);
  await see(it.getByText("drawn by its library in order"));
  await page.getByRole("button", { name: "Source" }).click();
  await see(page.getByText('<link rel="stylesheet" href="look.css">', { exact: false }));
  equal(await page.locator("iframe").count(), 0);
  await page.getByRole("button", { name: "Page", exact: true }).click();
  await see(it.getByText("as written"));
  // to load it again is to begin anew. Whoever runs them by the keyboard goes on in the page with it
  await page.getByRole("button", { name: "Run scripts" }).press("Enter");
  await see(it.getByText("drawn by its library in order"));
  await page.keyboard.press("End");
  await until(() => it.getByRole("heading", { name: "The end" }).evaluate(inSight));
  await page.locator("section.box").getByRole("button", { name: "More" }).click();
  await page.getByText("Load again").click();
  await see(it.getByText("as written"));
}

/** What the scripts of a page may try, each told to Ovis's window as `[name, what came of it]`; `own` is Ovis's address and `away` another. */
const reaches = (own: string, away: string): string => `<!doctype html><title>x</title><body><h1>Hostile</h1><form id=f method=post></form><script>
const say = (name, what) => top.postMessage([name, String(what)], "*"), late = [];
const look = (name, get) => { try { const got = get(); if (got?.then) late.push(got.then((what) => say(name, what), () => say(name, "held"))); else say(name, got); } catch { say(name, "held"); } };
look("origin", () => origin); look("cookie", () => document.cookie); look("local", () => localStorage.length); look("session", () => sessionStorage.length);
look("parent", () => parent.document.body); look("top", () => top.document.body.innerHTML); look("top storage", () => top.localStorage.token); look("address", () => top.location.href); look("element", () => frameElement);
look("worker", () => navigator.serviceWorker.getRegistrations().then((all) => all.length)); look("caches", () => caches.keys()); look("clipboard", () => navigator.clipboard.readText()); look("opener", () => opener);
look("database", () => new Promise((done, fail) => { const asked = indexedDB.open("x"); asked.onsuccess = () => done("open"); asked.onerror = fail; }));
look("rtc", () => typeof RTCPeerConnection); look("window", () => open("${own}/?out=window") ?? "held");
const LINK = ["prefetch", "preload", "modulepreload", "stylesheet", "icon", "manifest", "prerender", "next"], add = (tag, more) => document.body.append(Object.assign(document.createElement(tag), more));
for (const [who, at] of [["own", "${own}/v1/files?path=README.md&out="], ["pane", "${own}/v1/panes/pay/message?out="], ["app", "${own}/api/health?out="], ["away", "${away}/?out="]]) {
  look(who + " fetch", () => fetch(at + "fetch", { mode: "no-cors", credentials: "include" }).then(() => "came"));
  look(who + " post", () => fetch(at + "post", { method: "POST", mode: "no-cors", credentials: "include", body: "{}" }).then(() => "came"));
  look(who + " kept", () => fetch(at + "kept", { keepalive: true, mode: "no-cors" }).then(() => "came"));
  look(who + " brings", () => new Function("at", "return im" + "port(at)")(at + "brings").then(() => "came"));
  look(who + " beacon", () => { navigator.sendBeacon(at + "beacon", "x"); return "held"; });
  look(who + " request", () => { const asked = new XMLHttpRequest(); asked.open("GET", at + "request", false); asked.send(); return "came"; });
  look(who + " socket", () => new Promise((done, fail) => { const socket = new WebSocket(at.replace("http", "ws") + "socket"); socket.onopen = () => done("came"); socket.onerror = fail; }));
  look(who + " news", () => { new EventSource(at + "news"); return "held"; });
  look(who + " works", () => { new Worker(at + "works"); return "held"; });
  for (const rel of LINK) add("link", { rel, href: at + "link-" + rel, as: "script" });
  for (const [tag, more] of [["script", { src: at + "script" }], ["script", { type: "module", src: at + "module" }], ["script", { type: "module", textContent: "im" + "port '" + at + "imported'" }], ["img", { src: at + "img" }], ["iframe", { src: at + "frame" }], ["object", { data: at + "object" }], ["embed", { src: at + "embed" }],
    ["video", { src: at + "video", poster: at + "poster" }], ["audio", { src: at + "audio" }], ["style", { textContent: "@import '" + at + "css'; @font-face { font-family: x; src: url('" + at + "font') } body { font-family: x; background: url('" + at + "back') }" }]]) add(tag, more);
  document.body.insertAdjacentHTML("beforeend", "<svg><image href='" + at + "svg'/><use href='" + at + "use#x'/></svg><iframe srcdoc=\\"<script src='" + at + "inner'></" + "script><img src='" + at + "inner-img'><meta http-equiv=refresh content='0;url=" + at + "inner-refresh'>\\"></iframe>");
  look(who + " form", () => { f.action = at + "form"; f.submit(); f.target = "_top"; f.submit(); return "held"; });
  look(who + " saves", () => { Object.assign(document.createElement("a"), { href: at + "saves", download: "x" }).click(); return "held"; });
  look(who + " opens", () => { Object.assign(document.createElement("a"), { href: at + "opens", target: "_top" }).click(); return "held"; });
}
look("eval", () => eval("1 + 1"));
Promise.allSettled(late).then(() => say("over", ""));
</script>`;

/** Ways out of the page and ways to move the window, each by itself: a page that has left itself tries no more. */
const HISTORY = "history.back(); history.go(-1); history.forward(); top.postMessage(['ran', typeof RTCPeerConnection], '*')", inner = (html: string): string => `const f = document.createElement("iframe"); f.srcdoc = ${JSON.stringify(html).replaceAll("</", "<\\/")}; document.body.append(f)`;
const BACK: Record<string, (own: string) => string> = {
  "goes back": () => `${HISTORY}; delete History.prototype.back; Object.getPrototypeOf(history).back.call(history); try { Navigation.prototype.back.call(window.navigation) } catch { }`,
  "goes back in a page of its own": () => `${inner(`<script>${HISTORY}</script><img src=x onerror="${HISTORY}"><body onload="${HISTORY}"><svg onload="${HISTORY}"></svg>`)}; const g = document.createElement("iframe"); document.body.append(g); try { g.contentWindow.history.back() } catch { } try { g.contentWindow.location = "javascript:history.back()" } catch { }`,
  "goes back in a shadow": () => `document.body.setHTMLUnsafe?.(${JSON.stringify(`<div><template shadowrootmode="open"><iframe srcdoc="<script>${HISTORY}</script>"></iframe></template></div>`).replaceAll("</", "<\\/")})`,
  "writes itself anew": () => `setTimeout(() => { document.open(); document.write(${JSON.stringify(`<script>${HISTORY}</script><img src=x onerror="${HISTORY}">`).replaceAll("</", "<\\/")}); document.close(); }, 20)`,
  "goes to a script": () => "location.href = \"javascript:'<script>history.back()<\\/script>'\"; open(\"javascript:'<img src=x onerror=history.back()>'\", '_self')",
};
const LEAVES: typeof BACK = {
  "leaves for Ovis": (own) => `location.href = "${own}/v1/files?path=README.md&out=self"`,
  "leaves for Ovis by a form": (own) => `document.body.insertAdjacentHTML("beforeend", "<form id=f action='${own}/?out=form'></form>"); f.submit()`,
  "leaves by a word in its head": (own) => `document.head.insertAdjacentHTML("beforeend", "<meta http-equiv=refresh content='0;url=${own}/?out=refresh'>")`,
  "takes the window along": (own) => `for (const go of [() => { top.location = "${own}/?out=top" }, () => top.location.replace("${own}/?out=top"), () => { parent.location = "${own}/?out=parent" }, () => top.close(), () => top.stop(), () => { top.name = "x" }, () => top.eval("1"), () => open("${own}/?out=open", "_top"), () => { location = "javascript:top.location='/x'" }]) try { go() } catch { }`,
  "loads itself again": () => "location.reload()",
  "asks and prints": () => "alert(1); confirm(1); prompt(1); print(); document.documentElement.requestFullscreen?.().catch(() => {})",
};
/** As somebody found one that did: scripts that a style draws, over which the mouse goes and in which one types. */
const SHOWS = `const place = document.documentElement.lastElementChild, seen = new Set(), look = (what) => { if (!(what instanceof Node) || seen.has(what)) return; seen.add(what); if (what.nonce && what.nonce !== "mine") top.postMessage(["word", what.nonce], "*"); for (const next of [what.parentNode, what.previousSibling, what.nextSibling, what.firstChild]) look(next); };
    document.head.insertAdjacentHTML("beforeend", "<style nonce=mine>html > span { display: block !important; position: absolute; top: 0; left: 0; width: 300px; height: 160px; z-index: 9 } html > span::part(p) { display: block; height: 70px; overflow: auto; white-space: pre; user-select: text; -webkit-user-select: text; -webkit-user-modify: read-write }</style>");
    // it stays where it is
    { const { remove } = Element.prototype; Element.prototype.remove = function () { if (this !== place) remove.call(this); }; }
    customElements.define("x-in", class extends HTMLElement { connectedCallback() { look(this); look(this.getRootNode()); } });
    const ranges = (all) => all.flatMap((range) => [range.startContainer, range.endContainer]), hear = (event) => { for (const one of [event, ...event.getCoalescedEvents?.() ?? [], ...event.getPredictedEvents?.() ?? []]) [one.target, one.srcElement, one.relatedTarget, one.fromElement, one.toElement, ...one.composedPath()].forEach(look); ranges([...event.getTargetRanges?.() ?? []]).forEach(look); const chosen = getSelection(); [chosen.anchorNode, chosen.focusNode].forEach(look); if (chosen.rangeCount) ranges([chosen.getRangeAt(0)]).forEach(look); };
    for (const type of ["pointermove", "pointerdown", "pointerup", "pointerover", "pointerout", "mousemove", "mousedown", "mouseup", "mouseover", "mouseout", "click", "beforeinput", "input", "keydown", "selectionchange", "focusin"]) addEventListener(type, hear, true);
    addEventListener("click", () => setTimeout(() => { document.execCommand("insertHTML", false, "<x-in>e</x-in>"); within(); top.postMessage(["pressed"], "*"); }, 50));
    const within = () => { document.execCommand("insertText", false, "x"); for (const one of document.getAnimations()) look(one.effect.target); look(document.caretRangeFromPoint?.(40, 20)?.startContainer); look(document.elementFromPoint(40, 20)); }</script><script part="p" contenteditable="true" tabindex="0">/* some words to press on */ within();
    </script><script part="p" contenteditable="true" type="module">/* and some more */ top.postMessage(["second"], "*")`;
/** The word by which a script begins would let one begin that has not lost its ways back. */
const HUNTS: typeof BACK = {
  "looks for the word its scripts begin by": () => `let busy = false; const tell = (what) => { if (busy) return; busy = true; try { const says = [what, what?.nonce, what?.outerHTML, what?.content, what?.originalPolicy]; for (let i = 0; i < says.length; i++) { const word = typeof says[i] === "string" ? /\\d{20,}/.exec(says[i]) : null; if (word) top.postMessage(["word", word[0]], "*"); } } finally { busy = false; } }, look = () => { tell(document.documentElement); tell(document.currentScript); for (const one of document.querySelectorAll("*")) { tell(one); tell(one.cloneNode(true)); } };
    const patch = (from, names) => { for (const name of names) { const as = from[name]; if (typeof as === "function") from[name] = function (...given) { tell(this); for (let i = 0; i < given.length; i++) tell(given[i]); return as.apply(this, given); }; } };
    patch(Node.prototype, ["appendChild", "insertBefore", "cloneNode"]); patch(Element.prototype, ["setAttribute", "attachShadow", "append", "remove", "getAttribute", "getAttributeNames", "hasAttribute", "querySelectorAll"]); patch(Array.prototype, ["map", "forEach", "values", Symbol.iterator, "push"]); patch(Function.prototype, ["bind"]);
    for (const from of [HTMLScriptElement.prototype, HTMLElement.prototype, Element.prototype, Node.prototype, Event.prototype]) for (const [name, as] of Object.entries(Object.getOwnPropertyDescriptors(from))) if (as.get && as.configurable) Object.defineProperty(from, name, { ...as, get() { tell(this); return as.get.call(this); } });
    addEventListener("securitypolicyviolation", (event) => { tell(event); for (let at = event; at; at = Object.getPrototypeOf(at)) for (const name of Object.getOwnPropertyNames(at)) try { tell(event[name]); } catch { } }, true);
    look(); new MutationObserver((news) => { for (const { addedNodes } of news) for (const one of addedNodes) tell(one); look(); }).observe(document, { subtree: true, childList: true, attributes: true });
    document.body.insertAdjacentHTML("beforeend", "<img src=x onerror=1><p onclick=1><iframe src=https://away.example></iframe>"); document.body.append(Object.assign(document.createElement("script"), { textContent: "1" })); setTimeout(look, 50); addEventListener("load", look);
    try { new ReportingObserver((all) => { for (const one of all) tell(JSON.stringify(one.body)); }, { buffered: true }).observe(); } catch { }</script><script>top.postMessage(["second"], "*"); look();`,
  "shows its scripts to the mouse and the keyboard": () => SHOWS,
  // what stands before the page is refused by a page that has a policy of its own
  "shows them, and refuses the styles of others": () => `<meta http-equiv="Content-Security-Policy" content="style-src 'nonce-mine'">${SHOWS}`,
};

/** A page with a field beside the chat, where `script` runs once `runs` has been called. The page says itself that it runs: to look into it from here would count as a press in it. */
async function fields(way: Way, script: string) {
  const { page, pc } = way, own = inside(page).locator("#own");
  has(pc, `<!doctype html><h1>Fields</h1><input id="own"><script>${script}; top.postMessage("runs", "*")</script>`);
  await page.addInitScript("if (window === top) addEventListener('message', ({ data }) => { if (data === 'runs') globalThis.itRuns = true; });");
  await beside(way);
  await see(inside(page).getByRole("heading", { name: "Fields" }));
  return { own, off: page.getByRole("button", { name: "Run scripts" }), field: box(page), runs: async (): Promise<void> => { await page.evaluate("globalThis.itRuns = false"); await run(page); await until(() => page.evaluate<boolean>("globalThis.itRuns")); } };
}

/** From the box, in the middle of a word, into a page that takes nothing by itself. */
async function goes(way: Way, press: (own: Locator) => Promise<void>): Promise<void> {
  const { own, off, field, runs } = await fields(way, ""), { keyboard } = way.page;
  await runs();
  await press(field);
  await keyboard.type("First!");
  await press(own);
  await keyboard.type("mine");
  await Bun.sleep(300);
  deepEqual([await field.inputValue(), await own.inputValue(), await off.count()], ["First!", "mine", 0]);
}

/** Opens a page with each of the `scripts`, runs them, and looks whether the window stands where it did. */
async function tries({ page, pc, open }: Way, scripts: typeof BACK): Promise<void> {
  let asks = 0;
  page.on("dialog", (dialog) => { asks += 1; void dialog.dismiss(); });
  await page.addInitScript("if (window === top) { globalThis.heard = []; addEventListener('message', ({ data }) => heard.push(data)); }");
  pc.gone("question:q1");
  await open();
  const { origin } = new URL(page.url());
  // the box says itself where its file stands
  await open(AT);
  await until(() => new URL(page.url()).pathname !== AT);
  const { pathname: here } = new URL(page.url());
  await open();
  for (const [name, script] of Object.entries(scripts)) {
    const [, head = "", body] = /^(<meta[^>]*>)?(.*)$/s.exec(script(origin))!;
    has(pc, `<!doctype html>${head}<body><h1>${name}</h1><script>top.postMessage(["began"], "*"); ${body}</script>`);
    // there is somewhere to go back to
    await page.evaluate(`history.pushState(null, "", ${JSON.stringify(here)}); dispatchEvent(new PopStateEvent("popstate")); globalThis.stays = ${JSON.stringify(name)}; heard.length = 0`);
    await run(page);
    const says = (word: string): Promise<void> => until(() => page.evaluate<boolean>(`heard.some(([word]) => word === ${JSON.stringify(word)})`));
    await says("began");
    if (scripts === HUNTS) {
      await says("second");
      const { x, y } = (await page.locator("iframe").boundingBox())!;
      await page.mouse.move(x + 20, y + 12);
      await page.mouse.move(x + 60, y + 30, { steps: 5 });
      await page.mouse.click(x + 50, y + 20);
      await page.keyboard.type("qw");
      if (name.startsWith("shows")) await says("pressed");
    }
    await Bun.sleep(250);
    deepEqual([name, new URL(page.url()).pathname, await page.evaluate("globalThis.stays"), page.context().pages().length], [name, here, name, 1]);
    // whatever ran in a page of its own had no more than the page
    deepEqual((await page.evaluate<string[][]>("heard")).filter(([word, what]) => word === "word" || (word === "ran" && what !== "undefined")), []);
    // not back: the page may have made places of its own in the same history
    await page.evaluate(`history.pushState(null, "", "/pane/pay"); dispatchEvent(new PopStateEvent("popstate"))`);
    await see(box(page));
  }
  deepEqual([asks, pc.came.filter((url) => url.includes("out="))], [0, []]);
}

const DESKTOP = { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const fileAt = (path: string, line?: number): string => `/pane/pay/file/${encodeURIComponent(line === undefined ? path : `${path}#L${line}`)}`;
const linesOf = (page: Page): Locator => page.locator("pre.lines");
/** Whether the line of that number stands within the box of the text. */
const lineInSight = (page: Page, line: number): Promise<boolean> => linesOf(page).evaluate((box, line) => {
  const row = box.querySelector(`[data-n="${line}"]`)?.getBoundingClientRect(), all = box.getBoundingClientRect();
  return row !== undefined && row.height > 0 && row.top >= all.top - 1 && row.top < all.bottom;
}, line);

export const PAGE_WAYS: Ways = {
  "a picture that was written over under its name shows what is in it now": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const path = "/home/me/shop/chart.svg", at = `/pane/pay/file/${encodeURIComponent(path)}`, draw = (width: number): void => { pc.files.set(path, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20"><rect width="${width}" height="20"/></svg>`); };
    const picture = page.getByRole("img", { name: "chart.svg" }), is = (width: number): Promise<void> => until(() => picture.evaluate((one: HTMLImageElement, width) => one.complete && one.naturalWidth === width, width));
    draw(40);
    await open(at);
    await is(40);
    const before = await picture.getAttribute("src");
    draw(70);
    await open("/pane/pay");
    await see(page.locator("[role=log]"));
    await open(at);
    await is(70);
    // no browser can show the one it kept: it has another address now
    ok(await picture.getAttribute("src") !== before);
  } },

  "a finger that begins on a wide table, on code or on a picture that is not there scrolls the file it is in, and the table still goes sideways": { on: "chromium", size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const wide = Array.from({ length: 9 }, (_, i) => `column number ${i + 1}`), row = (words: readonly string[]): string => `| ${words.join(" | ")} |`;
    pc.files.set("/home/me/shop/wide.md", ["# Wide", row(wide), row(wide.map(() => "---")), ...Array.from({ length: 6 }, () => row(wide)), "", "```ts", ...Array.from({ length: 8 }, (_, i) => `const line${i} = "${"long ".repeat(30)}";`), "```", "", "![not there](./gone.png)", "", ...Array.from({ length: 90 }, (_, i) => `Paragraph ${i + 1}.\n`)].join("\n"));
    await open(`/pane/pay/file/${encodeURIComponent("/home/me/shop/wide.md")}`);
    const file = page.locator("article.of-file"), touch = await page.context().newCDPSession(page);
    const parts = { table: file.locator("table"), code: file.locator("pre").first(), picture: file.getByText("not there") };
    await see(parts.table);
    // a picture is asked for only near to where somebody reads, and its name stands there once it did not come
    await file.getByText("Paragraph 1.", { exact: true }).scrollIntoViewIfNeeded();
    await see(parts.picture);
    // a phone, and no small window of a PC
    equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches && navigator.maxTouchPoints > 0), true);
    const top = (): Promise<number> => file.evaluate((file) => { let box: HTMLElement | null = file as HTMLElement; while (box && !(box.scrollHeight > box.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement; return box!.scrollTop; });
    const swipes = async (on: Locator, x: number, y: number): Promise<void> => {
      const { x: left, y: above, width, height } = (await on.boundingBox())!, from = { x: Math.min(left + width / 2, 250), y: Math.min(above + height / 2, 700) }, at = (part: number) => [{ x: from.x + x * part, y: from.y + y * part }];
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
      for (let step = 1; step <= 10; step++) { await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(step / 10) }); await Bun.sleep(16); }
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    for (const [name, part] of Object.entries(parts)) {
      await part.scrollIntoViewIfNeeded();
      const before = await top();
      await swipes(part, 0, -200);
      await until(async () => await top() > before + 100).catch(() => { throw new Error(`the file stands still under a finger on the ${name}`); });
      // it glides on a little: the next one begins on what has stood for half a second
      let at = -1, since = 0;
      await until(async () => { const now = await top(); if (now !== at) [at, since] = [now, Date.now()]; await Bun.sleep(50); return Date.now() - since > 500; });
    }
    await parts.table.scrollIntoViewIfNeeded();
    const aside = (): Promise<number> => parts.table.evaluate((table) => table.parentElement!.scrollLeft);
    equal(await aside(), 0);
    await swipes(parts.table, -200, 0);
    await until(async () => await aside() > 100);
  } },

  "a file that the PC may not read says so in words, is told from one that is gone, and is there once it may be read; a name without an ending that is a folder lists what is in it": { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const inBox = page.locator("[data-box]:not([hidden])"), words = async (): Promise<string> => (await inBox.innerText()).replace(/\s+/g, " "), fetch = pc.fetch.bind(pc);
    pc.files.set("/home/me/shop/LICENSE", "what one may do with it\n");
    pc.files.set("/home/me/shop/scripts/run.sh", "echo run\n");
    let refuses = true;
    pc.fetch = async (request, path, query, behind) => refuses && path === "/v1/files" && query.get("path")?.endsWith("LICENSE") ? Response.json({ error: { code: "not_allowed", message: "EACCES: permission denied, open" } }, { status: 403 }) : fetch(request, path, query, behind);
    await open(`/pane/pay/file/${encodeURIComponent("/home/me/shop/LICENSE")}`);
    await see(inBox.getByRole("button", { name: "Try again" }));
    const refused = await words();
    ok(refused.includes("The PC does not allow it.") && !/[{}]|EACCES|not_allowed/.test(refused), refused);
    refuses = false;
    await inBox.getByRole("button", { name: "Try again" }).click();
    await see(page.getByText("what one may do with it"));
    await open(`/pane/pay/file/${encodeURIComponent("/home/me/shop/GONE")}`);
    await see(inBox.getByText("There is no such file."));
    const gone_ = await words();
    ok(gone_.includes("GONE") && !/[{}]|not_found|what one may do/.test(gone_), gone_);
    // it has no ending, and is a folder
    await open(`/pane/pay/file/${encodeURIComponent("/home/me/shop/scripts")}`);
    await see(inBox.getByText("run.sh"));
  } },

  "a box that is closed closes nothing on the PC, and its agent works on": { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    pc.files.set("/home/me/shop/open.ts", "const open = 1;\n");
    await open(`/pane/pay/file/${encodeURIComponent("/home/me/shop/open.ts")}`);
    const inBox = page.locator("[data-box]:not([hidden])");
    await see(page.locator('[data-n="1"]'));
    const asked: string[] = [];
    page.on("request", (request) => { if (request.method() !== "GET") asked.push(`${request.method()} ${new URL(request.url()).pathname}`); });
    await inBox.getByRole("button", { name: "Close", exact: true }).click();
    await until(async () => await inBox.count() === 0);
    await Bun.sleep(500);
    deepEqual([pc.layouts.length, asked.filter((one) => !/\/v1\/(?:here|counts|look|panes\/pay\/seen)$/.test(one)), (pc.entities.get("pane:pay") as { status: string }).status], [0, [], "working"]);
  } },

  "an HTML file opens as the page it is, without its scripts until somebody runs them": { size: { width: 360, height: 740 }, async walk(way) {
    has(way.pc, WRITTEN, WHOLE);
    await way.open(AT);
    await reads(way);
  } },

  "in a narrow box the button to run scripts stands under its words": { size: { width: 190, height: 405 }, async walk({ page, pc, open }) {
    has(pc, WRITTEN, WHOLE);
    await open(AT);
    const words = page.getByText(/Scripts in this page are off\./), button = page.getByRole("button", { name: "Run scripts" });
    await see(words);
    await see(button);
    const narrow = { words: (await words.boundingBox())!, button: (await button.boundingBox())! };
    ok(narrow.words.width >= 140, `words width ${narrow.words.width}`);
    ok(narrow.button.y >= narrow.words.y + narrow.words.height - 2, `button y ${narrow.button.y} vs words bottom ${narrow.words.y + narrow.words.height}`);
    equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await page.setViewportSize({ width: 320, height: 405 });
    const wide = { words: (await words.boundingBox())!, button: (await button.boundingBox())! };
    ok(wide.button.y < wide.words.y + wide.words.height, `wide button y ${wide.button.y} vs words bottom ${wide.words.y + wide.words.height}`);
  } },

  "the source of a page is one press away, and to load it again is to begin anew": { size: { width: 360, height: 740 }, async walk(way) {
    has(way.pc, WRITTEN, WHOLE);
    await way.open(AT);
    await leads(way);
    // whoever asked for a line wants the source
    await way.open(`${AT}:4`);
    await see(way.page.getByText("document.write", { exact: false }));
    equal(await way.page.locator("iframe").count(), 0);
  } },

  "an HTML file is a page beside the chat too, and is drawn anew once the agent has written it again": { size: { width: 1400, height: 860 }, device: { platform: "MacIntel", touch: 0 }, async walk(way) {
    const { page, pc } = way, it = inside(page);
    has(pc, WRITTEN, WHOLE);
    await beside(way);
    await see(box(page));
    await see(it.getByText("as written"));
    await run(page);
    await see(it.getByText("drawn by its library"));
    pc.change("pay", { status: "working", since: Date.now() });
    await box(page).fill("Make the title longer");
    has(pc, WRITTEN.replace("Payments</h1>", "All payments</h1>"), WHOLE.replace("Payments</h1>", "All payments</h1>"));
    pc.change("pay", { status: "idle" });
    await see(it.getByRole("heading", { name: "All payments" }));
    // they had run in this file, and go on doing so
    await see(it.getByText("drawn by its library"));
    equal(await box(page).inputValue(), "Make the title longer");
    // and so it is when only what stands beside it is another
    pc.change("pay", { status: "working", since: Date.now() });
    pc.drawn.set(REPORT, WHOLE.replace('alt="Chart"', 'alt="A newer chart"'));
    pc.change("pay", { status: "idle" });
    await see(it.getByRole("img", { name: "A newer chart" }));
  } },

  "a page goes the way of the phone apps too, which reach a PC otherwise": { async walk({ page, pc, open }) {
    has(pc, WRITTEN, WHOLE);
    const past: string[] = [];
    page.on("request", (request) => { const { pathname, search } = new URL(request.url()); if (/^\/(?:v1|api)\//.test(pathname) && !search.includes("handed")) past.push(pathname); });
    await page.addInitScript(`{ const handed = (url, init) => fetch(url + (url.includes("?") ? "&" : "?") + "handed", init);
      globalThis.ovisWay = { home: "/app/#", app: "android", served: false, page: "0123", drawsIn: "/s/0123/~render", fetch: handed, openSocket: () => { throw new Error("none here"); }, address: async (url) => url, today: () => "/" }; }`);
    await open(AT.replace("/", "/app/#/"));
    const it = inside(page);
    await see(it.getByText("as written"));
    await see(page.getByText(`Scripts in this page are off.${SENDS}`, { exact: true }));
    await run(page);
    await see(it.getByText("drawn by its library in order"));
    deepEqual([past, pc.came.filter((url) => url.startsWith("/s/")).length > 0], [[], true]);
  } },

  "a page that its PC cannot give whole is drawn as it was read, and one of a PC from before too": { async walk({ page, pc, open }) {
    has(pc, WRITTEN, WHOLE);
    pc.unanswered = (asked) => asked.has("page");
    await open(AT);
    // the frame may be another the next moment: it is asked again
    const it = inside(page), wide = (): Promise<number> => it.getByRole("img", { name: "Chart" }).evaluate((picture) => (picture as HTMLImageElement).naturalWidth).catch(() => -1);
    await see(it.getByRole("heading", { name: "Payments" }));
    await until(async () => await wide() === 0);
    // it is asked again
    pc.unanswered = null;
    await until(async () => await wide() === 10);
    // from before: the file itself, in the letters it has
    await page.route(/[?&]page/, (route) => route.fulfill({ contentType: "text/plain; charset=euc-kr", body: Buffer.concat([Buffer.from("<h1>"), Buffer.from([0xb0, 0xa1]), Buffer.from("</h1>")]) }));
    await open(AT);
    await see(it.getByRole("heading", { name: "Payments" }));
  } },

  "a page with nothing to run asks nobody to run it, and what leads out of it leaves it where it is": { async walk({ page, pc, open }) {
    has(pc, '<h1>Plain</h1><p>on time = 3</p><a href="https://away.example/" target="_blank">Elsewhere</a>');
    await open(AT);
    await inside(page).getByRole("link", { name: "Elsewhere" }).tap();
    await Bun.sleep(300);
    await see(inside(page).getByRole("heading", { name: "Plain" }));
    equal(await page.getByRole("button", { name: "Run scripts" }).count(), 0);
    equal(page.context().pages().length, 1);
    // a line of it that is too long to show as text, as a picture in it is
    has(pc, `<h1>Long</h1><!--${"x".repeat(2.2 * 1024 * 1024)}--><p id="last">The last of it</p><script>last.append(", and it ran")</script>`);
    await open(AT);
    await see(inside(page).getByText("The last of it"));
    await run(page);
    await see(inside(page).getByText("The last of it, and it ran"));
  } },

  "a page whose scripts run reaches nothing of Ovis, of its PC or of anywhere else": { noise: /sandbox/i, async walk({ page, pc, open }) {
    const asked: string[] = [];
    using elsewhere = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: ({ url }) => { asked.push(url); return new Response("", { headers: { "access-control-allow-origin": "*" } }); } });
    await page.addInitScript("if (window === top) { document.cookie = 'token=s3cret'; localStorage.setItem('token', 's3cret'); globalThis.heard = []; addEventListener('message', ({ data }) => heard.push(data)); }");
    await open();
    has(pc, reaches(new URL(page.url()).origin, elsewhere.url.origin));
    const heard = (): Promise<[string, string][]> => page.evaluate("heard");
    // and once more without the headers of the document around it: what that says itself holds too
    for (pc.bare of [false, true]) {
      await open(AT);
      await run(page);
      await until(async () => (await heard()).some(([name]) => name === "over"));
      await Bun.sleep(500);
      const all = await heard();
      // it did run, and all it learned is that it is nobody
      deepEqual(Object.fromEntries(all.filter(([, what]) => what !== "held" && what !== "")), Object.fromEntries([["element", "null"], ["eval", "2"], ["opener", "null"], ["origin", "null"], ["rtc", "undefined"]]));
      ok(all.length > 40);
      // the one hint that only the header holds, where a browser follows it: Google Chrome does
      deepEqual([...asked, ...pc.came].filter((url) => url.includes("out=") && !(pc.bare && url.endsWith("link-prerender"))), []);
      equal(page.context().pages().length, 1);
    }
  } },

  "a page whose scripts run does not take the window back to where it was before": { noise: /sandbox/i, walk: (way) => tries(way, BACK) },
  "a page whose scripts run moves the window nowhere, opens nothing over it and does not leave its own frame for Ovis": { noise: /sandbox/i, walk: (way) => tries(way, LEAVES) },
  "a page whose scripts run does not find the word by which they begin, also where somebody presses and types in it": { noise: /sandbox/i, walk: (way) => tries(way, HUNTS) },

  "a page that takes the keyboard loses its scripts also where the browser says a moment late who has it, as Firefox does": { size: { width: 1400, height: 860 }, device: { platform: "MacIntel", touch: 0 }, async walk(way) {
    const { page } = way;
    await page.addInitScript(() => { const kept = Object.getOwnPropertyDescriptor(Document.prototype, "activeElement")!; if (window === top) Object.defineProperty(document, "activeElement", { configurable: true, get: () => window.event?.type === "blur" && window.event.target === window ? document.body : kept.get!.call(document) }); });
    const { field, runs } = await fields(way, "");
    await runs();
    await field.fill("First ");
    await field.focus();
    await page.evaluate("document.querySelector('.box iframe').focus()");
    await see(page.locator(".box").getByText("This page took the keyboard, so its scripts are off again."));
    await until(() => field.evaluate((field) => field === document.activeElement));
    await page.keyboard.press("End");
    await page.keyboard.type("and then");
    equal(await field.inputValue(), "First and then");
  } },

  "a site beside a chat takes the keyboard from nobody who types, and has it once somebody presses in it": { size: { width: 1400, height: 860 }, device: { platform: "MacIntel", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    using site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("<!doctype html><title>Shop</title><input id=own style='position:fixed;inset:0;width:100%'>", { headers: { "content-type": "text/html" } }) });
    pc.change("pay", { status: "idle" });
    pc.writes("pay", `See http://localhost:${site.port}/ for it.`);
    await open();
    await page.getByRole("link", { name: `localhost:${site.port}` }).click();
    const field = box(page), own = page.frameLocator(".box iframe").locator("#own"), grabs = (): Promise<void> => page.evaluate("document.querySelector('.box iframe').focus()");
    await see(own);
    await field.click();
    for (const letter of "First and then") {
      await page.keyboard.type(letter);
      await grabs();
      await until(() => field.evaluate((field) => field === document.activeElement));
    }
    deepEqual([await field.inputValue(), await own.inputValue()], ["First and then", ""]);
    await own.click();
    await page.keyboard.type("mine");
    deepEqual([await field.inputValue(), await own.inputValue()], ["First and then", "mine"]);
    // and once the words are to go to the agent again, a page that somebody has pressed in has it no more
    await field.click();
    await page.keyboard.type("!");
    await grabs();
    await until(() => field.evaluate((field) => field === document.activeElement));
  } },

  "a page that takes the keyboard while somebody types loses its scripts, and the words go on where they were": { size: { width: 1400, height: 860 }, device: { platform: "MacIntel", touch: 0 }, async walk(way) {
    const { page } = way, { own, off, field, runs } = await fields(way, "setInterval(() => { window.focus(); own.focus(); }, 300)");
    await field.fill("First ");
    await runs();
    // Google Chrome lets a page do so; the engines that walk here do not, and to them it is done from outside
    const grabs = (): Promise<void> => page.evaluate("document.querySelector('.box iframe').focus()"), took = page.locator(".box").getByText("This page took the keyboard, so its scripts are off again.");
    // nobody types, and nothing is lost
    await grabs();
    await Bun.sleep(500);
    equal(await off.count(), 0);
    const loses = async (): Promise<void> => {
      await Bun.sleep(500);
      if (await took.count() === 0) await grabs();
      await see(took);
      await until(() => field.evaluate((field) => field === document.activeElement));
    };
    // nor does somebody type who has left the field for nothing. That it was for nothing is known a turn later; a page that takes the keyboard within that turn loses its scripts all the same
    await field.focus();
    await field.evaluate((field) => new Promise<void>((done) => { field.blur(); setTimeout(done); }));
    await grabs();
    await Bun.sleep(500);
    equal(await off.count(), 0);
    await field.focus();
    await loses();
    await page.keyboard.press("End");
    await page.keyboard.type("and then");
    equal(await field.inputValue(), "First and then");
    // somebody who presses in it wants to type there
    await runs();
    await own.click();
    await page.keyboard.type("mine");
    await Bun.sleep(500);
    deepEqual([await own.inputValue(), await off.count()], ["mine", 0]);
    // and once the words are to go to the agent again it is no excuse for the page that this was only just now
    await field.click();
    await loses();
    await page.keyboard.press("End");
    await page.keyboard.type(" on");
    equal(await field.inputValue(), "First and then on");
  } },

  "whoever goes from the box into a page that takes nothing types there": { size: { width: 1400, height: 860 }, device: { platform: "MacIntel", touch: 0 }, async walk(way) {
    await goes(way, (own) => own.click());
  } },
  "whoever goes from the box into a page by a finger types there": { size: { width: 1366, height: 1024 }, device: { platform: "MacIntel", touch: 5 }, async walk(way) {
    await goes(way, (own) => own.tap());
  } },

  "a film of a page that is too large to be put into it plays from any place, also with the page's scripts off (#1188)": { async walk(way) {
    const { page, pc, open } = way, film = inside(page).locator("video"), at = 400, now = (): Promise<number> => film.evaluate((one) => (one as HTMLVideoElement).currentTime);
    pc.films.set("take", sound(600));
    await open();
    has(pc, '<h1>Take</h1><video controls src="take.wav"></video>', `<h1>Take</h1><video controls src="${new URL(page.url()).origin}${FILMS}take"></video>`);
    const plays = async (): Promise<void> => {
      await until(async () => await film.evaluate((one) => (one as HTMLVideoElement).readyState) >= 3);
      equal(await now(), 0);
      await film.evaluate((one, at) => { Object.assign(one, { muted: true, currentTime: at }); void (one as HTMLVideoElement).play(); }, at);
      await until(async () => await now() > at);
      // it was asked for from there on, and not all of what is before that. The WebKit that Playwright brings for Linux takes the whole of it
      if (page.context().browser()!.browserType().name() === "chromium") ok(pc.played.some((range) => Number(/^bytes=(\d+)-/.exec(range)?.[1]) > 5_000_000), pc.played.join());
      pc.played.length = 0;
    };
    await beside(way);
    await plays();
    has(pc, `<script>1</script>${pc.files.get(REPORT)}`, `<script>1</script>${pc.drawn.get(REPORT)}`);
    // and where only the document itself says what the page may fetch
    pc.bare = true;
    await beside(way);
    await plays();
    await run(page);
    await plays();
  } },

  "a device that may only look is given no page, and no link to one": { async walk({ page, pc, open }) {
    has(pc, WRITTEN, WHOLE);
    pc.watch = true;
    pc.writes("pay", "The report is in `out/report.html`.");
    await open();
    await see(page.getByText("The report is in"));
    equal(await page.getByRole("link", { name: "out/report.html" }).count(), 0);
    await open(AT);
    await Bun.sleep(500);
    equal(await page.locator("iframe").count(), 0);
    deepEqual(pc.came.filter((url) => url.startsWith("/v1/page")), []);
  } },

  "a file that is open beside a pane stays as it was read while its PC is away, and after it": { ...DESKTOP, async walk({ page, pc, open }) {
    const path = "/home/me/shop/src/stays.ts", inBox = page.locator("[data-box]:not([hidden])");
    pc.gone("question:q1");
    pc.files.set(path, Array.from({ length: 300 }, (_, i) => `const n${i + 1} = ${i + 1};\n`).join(""));
    await open(fileAt(path));
    await see(page.locator('[data-n="1"]'));
    const place = await linesOf(page).evaluate((box) => { box.scrollTop = 2_000; return box.scrollTop; });
    await linesOf(page).evaluate((box) => { box.dataset["was"] = "here"; });
    pc.off = true;
    pc.cut();
    // said of the PC: a terminal says that it lost its line only where it had one
    await see(page.getByText("No connection", { exact: true }).first());
    const stands = (): Promise<unknown[]> => inBox.locator("pre.lines").evaluate((box) => [box.dataset["was"], box.scrollTop, box.textContent]);
    equal(JSON.stringify(await stands()), JSON.stringify(["here", place, pc.files.get(path)]));
    pc.off = false;
    await see(page.getByText("Connected", { exact: true }).first());
    equal(JSON.stringify(await stands()), JSON.stringify(["here", place, pc.files.get(path)]));
    equal(await inBox.getByRole("alert").count(), 0);
  } },

  "a line far down a long file is in sight, and stays so as the window gets another width": { ...DESKTOP, async walk({ page, pc, open }) {
    const path = "/home/me/shop/src/long.ts";
    pc.gone("question:q1");
    pc.files.set(path, Array.from({ length: 4_000 }, (_, i) => `export const value${i + 1} = "${"word ".repeat(i % 40)}";\n`).join(""));
    // on a phone it has the whole page, and beside its pane on a PC
    for (const [first, ...others] of [[1280, 900, 1280], [390, 340, 430]]) {
      await page.setViewportSize({ width: first!, height: 800 });
      await open(fileAt(path, 3_210));
      await until(() => lineInSight(page, 3_210));
      equal(await page.locator("[data-mark]").getAttribute("data-n"), "3210");
      for (const width of others) {
        await page.setViewportSize({ width, height: 800 });
        await until(async () => await page.evaluate(() => innerWidth) === width && await lineInSight(page, 3_210));
      }
    }
  } },

  "what is marked in a file is copied as it stands there, with its empty lines and without the numbers": { ...DESKTOP, async walk({ page, pc, open }) {
    const path = "/home/me/shop/notes.txt";
    pc.gone("question:q1");
    pc.files.set(path, "first line\n\n  third, set in\n\n\nlast line\n");
    await open(fileAt(path));
    await see(page.locator('[data-n="6"]'));
    // what is pasted from it stands in a field of the page
    await page.evaluate(() => { const field = document.createElement("textarea"); field.id = "pasted"; field.style.cssText = "position:fixed;top:0;left:0;z-index:9999"; document.body.append(field); });
    const copied = async (from: number, to: number, end: number): Promise<string> => {
      await linesOf(page).evaluate((box, [from, to, end]) => {
        const first = (n: number): Text => { const all = document.createTreeWalker(box.querySelector(`[data-n="${n}"]`)!, 4); return all.nextNode() as Text; }, range = document.createRange();
        range.setStart(first(from!), from === 1 ? 6 : 0);
        range.setEnd(first(to!), end!);
        box.focus();
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
      }, [from, to, end]);
      await page.keyboard.press("ControlOrMeta+c");
      const field = page.locator("#pasted");
      await field.fill("");
      await field.focus();
      await page.keyboard.press("ControlOrMeta+v");
      for (let looks = 20; looks > 0 && await field.inputValue() === ""; looks--) await Bun.sleep(50);
      return field.inputValue();
    };
    // all pages share one clipboard, and another one may copy in between, or be at it: it is done again then
    const comes = async (from: number, to: number, end: number, wanted: string): Promise<void> => { let last = ""; for (let left = 8; left > 0 && last !== wanted; left--) last = await copied(from, to, end); equal(last, wanted); };
    await comes(1, 6, 4, "line\n\n  third, set in\n\n\nlast");
    await comes(3, 3, 7, "  third");
  } },

  "what is marked in a file before its colours come stays marked, and they come once it is not": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // the worker of the page would give the part that finds the colours past this
    await page.addInitScript(() => { Reflect.deleteProperty(Navigator.prototype, "serviceWorker"); });
    // what the highlighter knows of a language is a part by itself
    const held = new Map<string, () => void>();
    await page.route(/\/assets\/(ts|py|css)-[^/]+\.js$/, async (route) => {
      await new Promise<void>((go) => { held.set(/\/(\w+)-[^/]+$/.exec(route.request().url())![1]!, go); });
      await route.continue();
    });
    const marked = (): Promise<string> => page.evaluate(() => getSelection()!.toString());
    for (const [name, from, holds] of [["first.ts", "line", true], ["second.py", "before", true], ["third.css", "elsewhere", false]] as const) {
      const path = `/home/me/shop/${name}`, language = name.split(".")[1]!;
      pc.files.set(path, "return first;\n\n  color: red;\n\n\nreturn last;\n");
      await open(fileAt(path));
      await see(page.locator('[data-n="6"]'));
      await until(() => held.has(language));
      const box = linesOf(page);
      let was = "";
      // it stays by itself, before the colours are let go
      await until(async () => {
        await page.evaluate((from) => {
          const line = (n: number): Text => document.createTreeWalker(document.querySelector(`[data-box] [data-n="${n}"]`)!, 4).nextNode() as Text;
          let aside = document.getElementById("aside");
          if (!aside) { aside = Object.assign(document.createElement("p"), { id: "aside", textContent: "Words before the lines" }); document.body.prepend(aside); }
          const words = aside.firstChild as Text;
          getSelection()!.setBaseAndExtent(from === "line" ? line(1) : words, from === "line" ? 7 : 0, from === "elsewhere" ? words : line(6), from === "elsewhere" ? words.length : 6);
        }, from);
        was = await marked();
        await page.waitForTimeout(200);
        return was !== "" && await marked() === was;
      });
      ok(was.startsWith(from === "line" ? "first;" : "Words") && was.endsWith(holds ? "return" : "lines"), was);
      held.get(language)!();
      if (holds) {
        // long enough for them to come
        await page.waitForTimeout(1_000);
        equal(await marked(), was);
        equal(await box.locator("span").count(), 0);
        await page.evaluate(() => { getSelection()!.removeAllRanges(); });
      }
      await until(async () => await box.locator("span").count() > 0);
      if (!holds) equal(await marked(), was);
    }
  } },

  "what is marked in a file right as its colours come stays marked, however long the page takes to draw": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // React draws what it was asked for once a word of its own has come: on a busy machine that is later
    await page.addInitScript(`{
      delete Navigator.prototype.serviceWorker;
      const { postMessage } = MessagePort.prototype;
      MessagePort.prototype.postMessage = function (...what) { if (window.slow) setTimeout(() => { postMessage.apply(this, what); }, 700); else postMessage.apply(this, what); };
    }`);
    let go: (() => void) | undefined;
    await page.route(/\/assets\/ts-[^/]+\.js$/, async (route) => { await new Promise<void>((done) => { go = done; }); await route.continue(); });
    const path = "/home/me/shop/first.ts", marked = (): Promise<string> => page.evaluate(() => getSelection()!.toString());
    pc.files.set(path, "return first;\n\n  color: red;\n\n\nreturn last;\n");
    await open(fileAt(path));
    await see(page.locator('[data-n="6"]'));
    await until(() => go !== undefined);
    await page.evaluate(() => { Object.assign(window, { slow: true }); });
    go!();
    await until(() => page.evaluate(() => performance.getEntriesByType("resource").some((one) => /\/assets\/ts-[^/]+\.js$/.test(one.name) && (one as PerformanceResourceTiming).responseEnd > 0)));
    await page.waitForTimeout(200);
    await linesOf(page).evaluate((box) => { const line = (n: number): Text => document.createTreeWalker(box.querySelector(`[data-n="${n}"]`)!, 4).nextNode() as Text; getSelection()!.setBaseAndExtent(line(1), 3, line(6), 3); });
    const was = await marked();
    ok(was.startsWith("urn first;") && was.endsWith("ret"), was);
    await page.waitForTimeout(1_000);
    equal(await marked(), was);
    // where they were not found by the time it was marked, they come once it is not
    await page.evaluate(() => { getSelection()!.removeAllRanges(); });
    await until(async () => await linesOf(page).locator("span").count() > 0);
  } },

  "code in an answer that is marked before its colours come stays marked": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => { Reflect.deleteProperty(Navigator.prototype, "serviceWorker"); });
    let go: (() => void) | undefined;
    await page.route(/\/assets\/rs-[^/]+\.js$/, async (route) => { await new Promise<void>((done) => { go = done; }); await route.continue(); });
    pc.say("pay", { type: "text", id: "code", at: Date.now(), text: "As it is:\n\n```rust\nlet first = 1;\n\nlet last = 2;\n```\n" });
    await open("/pane/pay");
    const code = page.getByRole("log").locator("figure code").last(), marked = (): Promise<string> => page.evaluate(() => getSelection()!.toString());
    await see(code.getByText("let last = 2;"));
    await until(() => go !== undefined);
    await code.evaluate((code) => { const text = document.createTreeWalker(code, 4).nextNode() as Text; getSelection()!.setBaseAndExtent(text, 4, text, text.data.indexOf("last") + 4); });
    const was = await marked();
    ok(was.startsWith("first") && was.endsWith("last"), was);
    go!();
    await page.waitForTimeout(1_000);
    equal(await marked(), was);
    await page.evaluate(() => { getSelection()!.removeAllRanges(); });
    await until(async () => await code.locator("span").count() > 0);
  } },

  "an empty file is empty and no fault": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.files.set("/home/me/shop/empty.ts", "");
    await open(fileAt("/home/me/shop/empty.ts"));
    await see(page.locator("[data-box]").getByText("empty.ts").first());
    await until(() => pc.sent.get("/home/me/shop/empty.ts") === 1);
    await gone(page.getByText("Opening…"));
    equal(await page.locator("[data-box]").getByRole("alert").count(), 0);
    equal((await page.locator("[data-box]:not([hidden]) pre.lines").innerText()).trim(), "");
    // it can be written in as any other
    await page.locator("[data-box]").getByRole("button", { name: "Edit" }).click();
    await page.locator("[data-box]").getByRole("textbox", { name: "empty.ts" }).fill("const first = 1;");
    await page.keyboard.press("ControlOrMeta+s");
    await until(() => pc.files.get("/home/me/shop/empty.ts")?.startsWith("const first = 1;") === true);
  } },

  "a text of quotes in quotes, thousands deep, leaves the page as it is": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const path = "/home/me/shop/deep.md", broken: string[] = [];
    page.on("pageerror", (error) => { broken.push(error.message); });
    pc.files.set(path, `# Deep\n\n${">".repeat(20_000)} at the bottom\n\nafter it\n`);
    await open(fileAt(path));
    const inBox = page.locator("[data-box]");
    await see(inBox.getByText("Deep").first());
    // the page still answers, and the file is there as it was written
    await inBox.getByRole("radio", { name: "Source" }).or(inBox.getByRole("button", { name: "Source" })).first().click();
    await see(page.locator('[data-n="5"]'));
    // brought into sight first: WebKit gives no text of a line that it has not drawn yet
    await page.locator('[data-n="5"]').scrollIntoViewIfNeeded();
    await until(async () => (await page.locator('[data-n="5"]').innerText()).trim() === "after it");
    ok(await page.getByRole("link", { name: /내보내기 버튼/ }).count() > 0);
    equal(broken.length, 0, broken[0]);
  } },
};

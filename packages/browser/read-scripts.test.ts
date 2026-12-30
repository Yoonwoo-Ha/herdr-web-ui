import { describe, expect, it } from "bun:test";
import { createContext, runInContext } from "node:vm";
import { Window } from "happy-dom";
import { isScript, type Script, scriptOf } from "./page-scripts.ts";
import { captchaScript, framePointScript, frameScript, hasScript, itemsScript, readRefsPageScript, toEndScript } from "./read-scripts.ts";

interface Read { text: string; cut: boolean; snapshot: string; frames: number; captcha?: string; more_elements?: number; elements: { ref: string; name: string; selector?: string; href?: string; value?: string; filled?: true; checked?: true; expanded?: boolean; disabled?: true }[] }
/** A page with that in it, and in the shadow root of each `<x-box>` what its `data-in` says. happy-dom lays nothing out: each element has a box, but one that is `hidden`, and one that is `data-below` stands further down than is in view. */
function pageOf(html: string, title = "Page") {
  const window = new Window({ url: "https://page.test/shop" }), { document } = window;
  document.title = title;
  document.body.innerHTML = html;
  for (const box of document.querySelectorAll("x-box")) box.attachShadow({ mode: "open" }).innerHTML = box.getAttribute("data-in") ?? "";
  type One = typeof document.body;
  const boxOf = (one: One) => {
    const side = one.closest("[hidden]") ? 0 : 40, top = one.closest("[data-below]") ? 5_000 : 0;
    return { left: 0, top, right: side, bottom: top + side, width: side, height: side };
  };
  window.Element.prototype.getBoundingClientRect = function (this: One) { return boxOf(this); } as never;
  window.Element.prototype.checkVisibility = () => true;
  // happy-dom knows no label of an option, nor what can be written in
  Object.defineProperty(window.HTMLOptionElement.prototype, "label", { get(this: One) { return this.getAttribute("label") || (this as unknown as { text: string }).text; }, configurable: true });
  Object.defineProperty(window.HTMLElement.prototype, "isContentEditable", { get(this: One) { return this.closest("[contenteditable='']") !== null; }, configurable: true });
  window.Range.prototype.getBoundingClientRect = function (this: { startContainer: { parentElement: One | null } & One }) { return (this.startContainer.parentElement ?? this.startContainer).getBoundingClientRect(); } as never;
  document.elementFromPoint = () => document.body as never;
  const getComputedStyle = (one: One) => ({ display: one.hasAttribute("hidden") ? "none" : /^(?:a|b|span|i|slot|button|input)$/.test(one.localName) ? "inline" : "block", visibility: "visible", cursor: "auto", overflowX: "visible", overflowY: one.style.getPropertyValue("overflow-y") || "visible", webkitTextSecurity: "none", position: "static", clip: "auto", clipPath: "none", pointerEvents: "auto", paddingLeft: "0px", paddingTop: "0px" });
  const context = createContext({ document, NodeFilter: window.NodeFilter, Node: window.Node, CSS: { escape: (id: string) => id }, URL, getComputedStyle, innerWidth: 1_000, innerHeight: 800, setTimeout, location: { href: "https://page.test/shop", origin: "https://page.test", host: "page.test" } });
  const runs = (script: Script): unknown => runInContext(String(script), context);
  return { document, context, runs, reads: (more: Partial<Parameters<typeof readRefsPageScript>[0]> = {}): Read => JSON.parse(JSON.stringify(runs(readRefsPageScript({ selector: null, visible: false, first: 0, maxText: 1_000, maxElements: 50, snapshotId: "s", documentId: "d", ...more })))) as Read };
}

describe("a read", () => {
  it("has one line for each control, with what it has by now and all that is needed to use it", () => {
    const { reads } = pageOf(`<a href="/cart?x=1">Cart</a><a href="https://other.test/a">Other</a><input aria-label="Email" type="email" value="kim@page.test"><input type="checkbox" aria-label="News" checked><button aria-expanded="false" disabled>More</button><textarea aria-label="Note">Hi
      there</textarea><select aria-label="City"><option>Seoul</option><option selected>Busan</option></select>`);
    expect(reads().snapshot.split("\n")).toEqual([
      `@e1 link "Cart" -> /cart?x=1`, `@e2 link "Other" -> https://other.test/a`, `@e3 textbox[email] "Email" value="kim@page.test"`, `@e4 checkbox "News" checked`,
      `@e5 button "More" expanded=false disabled`, `@e6 textbox "Note" value="Hi there"`, `@e7 combobox "City" options=["Seoul", "Busan" selected]`,
    ]);
  });

  it("says of a password, a code or a card that there is something, and never what", () => {
    for (const field of [`<input type="password" aria-label="Password" value="hunter2">`, `<input name="otp" aria-label="Code" value="hunter2">`, `<input autocomplete="cc-number" aria-label="Card" value="hunter2">`]) {
      const read = pageOf(field).reads();
      expect([read.elements[0]!.filled, JSON.stringify(read).includes("hunter2")]).toEqual([true, false]);
    }
    expect(pageOf(`<input type="password" aria-label="Password">`).reads().elements[0]).not.toHaveProperty("filled");
  });

  it("has a field that is read alone, with what it has, and the page itself where all of that is one", () => {
    const { reads } = pageOf(`<p>Beside</p><input id="q" value="ABC">`);
    expect(reads({ selector: "#q" })).toMatchObject({ snapshot: `@e1 textbox value="ABC"`, text: "" });
    // as the editors that stand in a frame of their own
    const editor = pageOf(`<p>Written here</p>`);
    editor.document.body.setAttribute("contenteditable", "");
    expect(editor.reads().snapshot).toBe(`@e1 textbox "Written here"`);
  });

  it("finds what stands in open shadow roots, in the order of the page, and gives it a ref and no selector", () => {
    const { reads, context } = pageOf(`<button id="a">First</button><x-box data-in="<p>Inside</p><button>Second</button><slot></slot>"><button id="c">Third</button></x-box><button id="d">Fourth</button>`), read = reads();
    expect(read.elements.map(({ ref, name, selector }) => [ref, name, selector])).toEqual([["@e1", "First", "#a"], ["@e2", "Second", undefined], ["@e3", "Third", "#c"], ["@e4", "Fourth", "#d"]]);
    expect(read.text).toMatch(/First[\s\S]*Inside[\s\S]*Second[\s\S]*Third[\s\S]*Fourth/);
    expect((context["__ovisBrowserRefs"] as { elements: Map<string, { textContent: string }> }).elements.get("@e2")!.textContent).toBe("Second");
  });

  it("tells of what is in view alone where that is asked, and counts what it has no room for", () => {
    const { reads } = pageOf(`<p>Above</p><button>Seen</button><div data-below><p>Below</p><button>Unseen</button></div>`), seen = reads({ visible: true });
    expect([seen.elements.map(({ name }) => name), seen.text]).toEqual([["Seen"], "Above\nSeen"]);
    expect(reads().elements).toHaveLength(2);
    expect(reads({ maxElements: 1 })).toMatchObject({ elements: [{ name: "Seen" }], more_elements: 1 });
    // the refs of a frame go on after those of the page
    expect(reads({ first: 7 }).elements.map(({ ref }) => ref)).toEqual(["@e8", "@e9"]);
  });

  it("tells the address of a link in a picture, which has it in another form", () => {
    const { document, reads } = pageOf(`<a id="its" href="/map">Map</a>`);
    Object.defineProperty(document.querySelector("#its"), "href", { value: { baseVal: "/map" } });
    expect(reads().elements[0]!.href).toBe("https://page.test/map");
  });

  it("has nothing to tell of a page that has just come, and fails for a part that is not there", () => {
    const page = pageOf("");
    page.document.body.remove();
    expect(page.reads()).toMatchObject({ text: "", elements: [], snapshot: "" });
    expect(pageOf("").reads({ selector: "#none" }) as unknown).toEqual({ error: "not_found" });
  });

  it("keeps the frames that it shows by their place, and none that nobody sees", () => {
    const { reads, runs, document } = pageOf(`<iframe id="one"></iframe><iframe hidden></iframe><x-box data-in="<iframe id='two'></iframe>"></x-box>`);
    expect(reads().frames).toBe(2);
    expect(runs(frameScript(0, false))).toBe(document.querySelector("#one"));
    expect((runs(frameScript(1, false)) as { id: string }).id).toBe("two");
    expect(runs(frameScript(2, false))).toBeUndefined();
    // whoever waits for something looks into those that are there by then, and the refs of the read stay where they were
    document.querySelector("#one")!.insertAdjacentHTML("beforebegin", `<iframe id="new"></iframe>`);
    expect(runs(hasScript({ text: "x" }))).toMatchObject({ has: false, frames: 3 });
    expect([(runs(frameScript(0, true)) as { id: string }).id, (runs(frameScript(0, false)) as { id: string }).id]).toEqual(["new", "one"]);
  });

  it("has as little of what is written in an editor for a code as of what stands in such a field, wherever it would be told", () => {
    const CODE = `<div contenteditable="" autocomplete="one-time-code" aria-label="Code" id="otp">123456</div>`;
    for (const html of [`<p>Before</p>${CODE}<p>After</p>`, `<p>Before</p><x-box data-in='${CODE}'></x-box><p>After</p>`]) {
      const { reads, runs } = pageOf(html), read = reads(), collected = runs(itemsScript({ items: "body", fields: {}, most: 5, pushes: false }));
      expect([read.text.replace(/\s+/g, " "), read.elements[0]]).toMatchObject(["Before After", { name: "Code", filled: true }]);
      for (const said of [read, reads({ visible: true }), reads({ selector: "#otp" }), collected, runs(itemsScript({ items: "body", fields: { code: "#otp" }, most: 5, pushes: false })), runs(hasScript({ text: "123456" }))]) expect(JSON.stringify(said)).not.toContain("123456");
      expect(runs(hasScript({ text: "123456" }))).toMatchObject({ has: false });
    }
    // what somebody writes in any other one is told
    expect(pageOf(`<div contenteditable="" aria-label="Note">Hi</div>`).reads().text).toBe("Hi");
  });

  it("tells of what can be seen alone, and not of what a list has that is scrolled to elsewhere", () => {
    const { reads, document } = pageOf(`<div id="list" style="overflow-y: auto"><button id="up">Up</button><p id="p">Down</p><button id="down">Down here</button></div><button id="out">Outside</button>`);
    const at = (id: string, top: number, height = 40): void => { document.querySelector(`#${id}`)!.getBoundingClientRect = () => ({ left: 0, top, right: 100, bottom: top + height, width: 100, height }) as never; };
    at("list", 0, 100); at("up", 10); at("p", 200); at("down", 300); at("out", 500);
    expect(reads({ visible: true })).toMatchObject({ elements: [{ name: "Up" }, { name: "Outside" }], text: "Up\nOutside" });
    expect(reads().elements.map(({ name }) => name)).toEqual(["Up", "Down here", "Outside"]);
  });
});

describe("whoever asks whether somebody is a person", () => {
  it("is told by name, and nobody is where nothing of that can be seen", () => {
    const says = (html: string, title?: string): unknown => pageOf(html, title).runs(captchaScript);
    for (const [from, who] of [["https://www.google.com/recaptcha/api2/anchor?k=1", "reCAPTCHA"], ["https://newassets.hcaptcha.com/c/1", "hCaptcha"], ["https://challenges.cloudflare.com/x", "Turnstile"], ["https://geo.captcha-delivery.com/c", "DataDome"], ["https://client-api.arkoselabs.com/f", "Arkose"]] as const) {
      const html = `<iframe src="${from}"></iframe>`;
      expect([who, says(html), says(html.replace("<iframe", "<iframe hidden"))]).toEqual([who, who, null]);
    }
    expect([says("", "Just a moment..."), says(`<div id="px-captcha"></div>`), says(`<iframe src="https://www.google.com/recaptcha/api2/anchor?size=invisible"></iframe>`), says("<p>Shop</p>")]).toEqual(["Cloudflare", "PerimeterX", null, null]);
  });
});

describe("what is waited for", () => {
  it("is there once it can be seen, however its words are broken and written, also in a shadow root", () => {
    const { runs } = pageOf(`<p>Order\n   <b>received</b></p><p hidden id="later">Shipped</p><x-box data-in="<i>Thank you</i>"></x-box>`), has = (sought: Parameters<typeof hasScript>[0]): unknown => (runs(hasScript(sought)) as { has: unknown }).has;
    expect([has({ text: "ORDER received" }), has({ text: "thank you" }), has({ text: "Refunded" }), has({ selector: "p" }), has({ selector: "#later" }), has({ selector: "i" })]).toEqual([true, true, false, true, false, true]);
  });
});

describe("what a list repeats", () => {
  const POSTS = `<article data-id="1"><h2>One</h2> <a href="/p/1">open</a></article><article data-id="2"><h2>Two</h2></article>`;
  const rows = (html: string, items: string, fields: Record<string, string> = {}, most = 10): unknown => (pageOf(html).runs(itemsScript({ items, fields, most, pushes: false })) as { rows?: unknown; error?: string });

  it("is told by the parts that somebody names, or by its words and its first link", () => {
    expect(rows(POSTS, "article", { title: "h2", url: "a@href", id: "@data-id" })).toMatchObject({ rows: [{ title: "One", url: "https://page.test/p/1", id: "1" }, { title: "Two", url: null, id: "2" }] });
    expect(rows(POSTS, "article")).toMatchObject({ rows: [{ text: "One open", link: "https://page.test/p/1" }, { text: "Two", link: null }] });
    expect(rows(POSTS, "article", {}, 0)).toMatchObject({ rows: [] });
    expect([rows(POSTS, "article["), rows(POSTS, "article", { a: "b[" })]).toEqual([{ error: "selector" }, { error: "field" }]);
    // what stands in a field, but no secret
    const FIELDS = `<li><input class="n" value="2"><input class="p" type="password" value="hunter2"></li>`;
    expect(rows(FIELDS, "li", { count: ".n@value", secret: ".p@value", SECRET: ".p@VALUE" })).toMatchObject({ rows: [{ count: "2", secret: null, SECRET: null }] });
  });

  it("says that it is another one by now as it grows, and what scrolls it", () => {
    const { runs, document } = pageOf(`<div id="box" style="overflow-y: auto">${POSTS}</div>`), looks = () => runs(itemsScript({ items: "article", fields: {}, most: 0, pushes: false })) as { says: string; left: number; by: number };
    Object.defineProperties(document.querySelector("#box"), { scrollHeight: { value: 900 }, clientHeight: { value: 300 }, scrollTop: { value: 100 } });
    const before = looks();
    expect(before).toMatchObject({ left: 500, by: 270 });
    document.querySelector("#box")!.insertAdjacentHTML("beforeend", "<article>Three</article>");
    expect(looks().says).not.toBe(before.says);
  });
});

it("has the caret go behind what a field has, but for what the page has marked itself", () => {
  const { document, runs } = pageOf(`<input value="ABCDEF">`), field = document.querySelector("input")!;
  Object.defineProperty(document, "activeElement", { value: field });
  for (const [from, to, then] of [[3, 3, [6, 6]], [0, 6, [0, 6]]] as const) {
    field.setSelectionRange(from, to);
    runs(toEndScript);
    expect([field.selectionStart, field.selectionEnd]).toEqual([...then]);
  }
});

it("says where a point of a frame is on the page, or why nobody can press there", async () => {
  const { document, runs, reads } = pageOf(`<iframe></iframe>`), frame = document.querySelector("iframe")!, at = () => runs(framePointScript(0, 5, 6));
  Object.defineProperties(frame, { offsetWidth: { value: 80 }, offsetHeight: { value: 80 }, clientLeft: { value: 2 }, clientTop: { value: 2 } });
  reads();
  document.elementFromPoint = () => frame as never;
  // it is shown half as large as it is
  expect(await at()).toEqual({ x: 3.5, y: 4 });
  document.elementFromPoint = () => document.body as never;
  expect(await at()).toEqual({ error: "covered" });
  frame.remove();
  expect(await at()).toEqual({ error: "stale" });
});

it("is known by its name on another computer too, with nothing in it but what it takes", () => {
  const read = { selector: null, visible: false, first: 0, maxText: 1, maxElements: 1, snapshotId: "s", documentId: "d" };
  for (const one of [captchaScript, toEndScript, frameScript(1, false), frameScript(1, true), framePointScript(0, 1.5, 2), hasScript({ text: "`${alert(1)}`\"" }), hasScript({ selector: "a" }), itemsScript({ items: "li", fields: { a: "b@href" }, most: 1, pushes: true }), readRefsPageScript(read)]) {
    const { script, given } = JSON.parse(JSON.stringify(one.called)) as Script["called"], there = scriptOf(script, given);
    expect([script, String(there), isScript(there)]).toEqual([script, String(one), true]);
  }
  const ran = "0); alert(1); (0";
  for (const [script, ...given] of [["frame", ran, false], ["frame", -1, false], ["frame", 1, ran], ["frame-point", 0, ran, 1], ["has", { text: "a", selector: "b" }], ["has", {}], ["items", { items: "a", fields: {}, most: ran, pushes: false }], ["items", { items: "a", fields: { a: 1 }, most: 1, pushes: false }], ["read-refs", { ...read, first: ran }], ["read-refs", { ...read, more: 1 }]] as const) expect([script, given, scriptOf(script, given)]).toEqual([script, [...given], undefined]);
});

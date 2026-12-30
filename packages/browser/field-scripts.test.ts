import { describe, expect, it } from "bun:test";
import { createContext, runInContext } from "node:vm";
import { Window } from "happy-dom";
import { keepFieldScript, replaceFieldScript } from "./field-scripts.ts";

describe("a field whose text is to be replaced", () => {
  /** What is said of `#it` in that page: before the click, which gives `click` the keyboard and may do more, with `marks` after it, and with `text` once that was sent. `turn`: what the page does as it is drawn next. */
  async function replaces(html: string, { marks = true, named = true, click = "#it", clicks, turn, text }: { marks?: boolean; named?: boolean; click?: string | null; clicks?: (window: Window) => void; turn?: (window: Window) => void; text?: (window: Window) => void } = {}) {
    const window = new Window();
    try {
      const { document } = window;
      document.body.innerHTML = html;
      type One = typeof document.body;
      // happy-dom has none of these
      Object.defineProperty(window.HTMLElement.prototype, "isContentEditable", { configurable: true, get(this: One) { return ["", "true", "plaintext-only"].includes(this.closest("[contenteditable]")?.getAttribute("contenteditable") ?? "false"); } });
      window.Element.prototype.getBoundingClientRect = function () { return { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }; } as never;
      window.Element.prototype.scrollIntoView = () => undefined;
      document.elementFromPoint = () => document.querySelector("[data-top]") ?? document.querySelector("#it") as never;
      let active: One = document.body;
      Object.defineProperty(document, "activeElement", { configurable: true, get: () => active });
      const world = createContext({
        document, NodeFilter: window.NodeFilter, MutationObserver: window.MutationObserver, getComputedStyle: (one: One) => ({ whiteSpace: one.closest("pre") ? "pre" : "normal" }), innerWidth: 100, innerHeight: 100, setTimeout, clearTimeout,
        addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window),
        // not at once, as in a browser: later than a timer of no length would be over
        requestAnimationFrame: (then: () => void) => { setTimeout(() => { turn?.(window); then(); }, 10); },
      });
      const asks = async (step: "looks" | "marks" | "took"): Promise<{ error?: string; left?: boolean; facts?: { secret?: true; name?: string } }> => runInContext(String(replaceFieldScript(named ? "#it" : null, null, "", "doc", "one", step)), world) as never;
      if (click && !named) active = document.querySelector(click) as One;
      let said = await asks("looks");
      if (marks && !said.error) {
        if (click) active = document.querySelector(click) as One;
        clicks?.(window);
        said = await asks("marks");
      }
      const it = document.querySelector("#it") as unknown as { selectionStart?: number | null; selectionEnd?: number } | null;
      const marked = it?.selectionStart === undefined || it.selectionStart === null ? String(document.getSelection()) : `${it.selectionStart}-${it.selectionEnd}`;
      if (text && !said.error) {
        text(window);
        said = await asks("took");
        // once, and for whoever kept it
        expect((await asks("took")).error).toBe("untaken");
      }
      return { said: said.error ? { error: said.error } : null, secret: said.facts?.secret, name: said.facts?.name, left: said.left, marked };
    } finally { window.close(); }
  }

  it("is a field for text, and nothing else, which is said before the click", async () => {
    for (const type of ["text", "search", "url", "tel", "email", "password", "number"]) expect([type, (await replaces(`<input id="it" type="${type}">`, { marks: false })).said]).toEqual([type, null]);
    expect((await replaces(`<textarea id="it"></textarea>`, { marks: false })).said).toBeNull();
    expect((await replaces(`<div id="it" contenteditable=""></div>`, { marks: false })).said).toBeNull();
    for (const type of ["date", "time", "month", "week", "datetime-local", "checkbox", "radio", "file", "button", "submit", "reset", "image", "range", "color"]) {
      expect([type, (await replaces(`<input id="it" type="${type}">`, { marks: false })).said]).toEqual([type, { error: "unsupported" }]);
    }
    for (const html of [`<select id="it" multiple><option>a</option></select>`, `<select id="it"></select>`, `<button id="it"></button>`, `<div id="it"></div>`, `<input id="it" disabled>`]) {
      for (const named of [true, false]) expect([html, (await replaces(html, { marks: false, named })).said]).toEqual([html, { error: "unsupported" }]);
    }
    expect((await replaces(`<iframe id="it"></iframe>`, { marks: false })).said).toEqual({ error: "frame" });
    expect((await replaces(`<input id="it">`, { marks: false, named: false, click: null })).said).toEqual({ error: "nothing" });
  });

  it("is no editor that has others in it, though each of those is one, and what cannot be written in there is no other", async () => {
    for (const inner of [`contenteditable=""`, `contenteditable="true"`, `contenteditable="plaintext-only"`]) for (const named of [true, false]) {
      expect([inner, (await replaces(`<div id="it" contenteditable=""><p>old</p><div contenteditable="false"><p ${inner}>else</p></div></div>`, { marks: false, named })).said]).toEqual([inner, { error: "nested" }]);
    }
    expect((await replaces(`<div id="it" contenteditable=""><p>old</p><b contenteditable="false">@Kim</b></div>`, { marks: false })).said).toBeNull();
    expect((await replaces(`<div contenteditable=""><p>old</p><p id="it" contenteditable="">else</p></div>`, { marks: false })).said).toBeNull();
  });

  it("is no editor that has fields of its own in it, but for boxes to tick, which are a part of its text", async () => {
    for (const [inner, error] of [[`<input value="keep">`, "nested"], [`<textarea>keep</textarea>`, "nested"], [`<select></select>`, "nested"], [`<input type="checkbox">`, null], [`<input type="hidden">`, null], [`<iframe></iframe>`, "nested"]] as const) {
      expect([inner, (await replaces(`<div id="it" contenteditable="">A<span contenteditable="false">${inner}</span>B</div>`, { marks: false })).said]).toEqual([inner, error && { error }]);
    }
  });

  it("is the very one from before the click, and no other that its selector names by then", async () => {
    const html = `<input id="it" value="A"><input type="password" value="saved">`;
    expect((await replaces(html, { clicks: ({ document }) => { const [one, other] = document.querySelectorAll("input"); one!.remove(); other!.id = "it"; }, click: "[type=password]" })).said).toEqual({ error: "elsewhere" });
  });

  it("is looked at once more after the page had a turn", async () => {
    const at = (window: Window) => window.document.querySelector("#it")!;
    for (const [does, turn, error] of [
      ["readonly", (window) => at(window).setAttribute("readonly", ""), "readonly"], ["disabled", (window) => at(window).setAttribute("disabled", ""), "unsupported"],
      ["another kind", (window) => at(window).setAttribute("type", "date"), "unsupported"], ["gone", (window) => at(window).remove(), "elsewhere"],
      ["marked otherwise", (window) => { (at(window) as unknown as HTMLInputElement).setSelectionRange(1, 2); }, "unmarked"],
    ] as [string, (window: Window) => void, string][]) expect([does, (await replaces(`<input id="it" value="old">`, { turn })).said]).toEqual([does, { error }]);
    expect((await replaces(`<div id="it" contenteditable="">old</div>`, { turn: (window) => { at(window).innerHTML = "<textarea>else</textarea>"; } })).said).toEqual({ error: "nested" });
  });

  it("is no control of its own that stands in an editor, nor an editor whose middle is one", async () => {
    for (const inner of [`<select id="it" multiple></select>`, `<button id="it"></button>`, `<input id="it" type="checkbox">`]) expect([inner, (await replaces(`<div contenteditable="">${inner}</div>`, { marks: false })).said]).toEqual([inner, { error: "unsupported" }]);
    expect((await replaces(`<div id="it" contenteditable="">a<input type="checkbox" data-top></div>`, { marks: false })).said).toEqual({ error: "covered" });
  });

  it("is no editor with a field in the shadow of what stands in it", async () => {
    const html = `<div id="it" contenteditable="">A<span contenteditable="false"></span>B</div>`;
    const shadow = (inner: string) => ({ document }: Window): void => { document.querySelector("span")!.attachShadow({ mode: "open" }).innerHTML = inner; };
    expect((await replaces(html, { clicks: shadow(`<input value="keep">`) })).said).toEqual({ error: "nested" });
    expect((await replaces(html, { clicks: shadow(`<b>@Kim</b>`) })).said).toBeNull();
    // its own, too
    expect((await replaces(html, { clicks: ({ document }) => { document.querySelector("#it")!.attachShadow({ mode: "open" }).innerHTML = `<input value="keep">`; } })).said).toEqual({ error: "nested" });
  });

  it("is told to be a secret one by what it is after the click", async () => {
    const html = `<input id="it" aria-label="City" value="old">`;
    expect([(await replaces(html)).secret, (await replaces(html, { turn: ({ document }) => document.querySelector("#it")!.setAttribute("autocomplete", "one-time-code") })).secret]).toEqual([undefined, true]);
  });

  it("has taken the text where it has something else than before, or just that, by when the page is done with it", async () => {
    const it = ({ document }: Window) => document.querySelector("#it")!, comes = (window: Window, data: string): void => { it(window).dispatchEvent(Object.assign(new window.Event("beforeinput", { bubbles: true, cancelable: true, composed: true }), { data })); };
    const writes = (window: Window, text: string): void => { const one = it(window) as unknown as HTMLInputElement; if (one.localName === "input") one.value = text; else one.textContent = text; };
    const input = `<input id="it" value="old"><input id="other">`, editor = `<div id="it" contenteditable="">old</div><p id="error"></p>`;
    for (const html of [input, editor]) {
      const took = async (text: (window: Window) => void) => (await replaces(html, { text })).said, untaken = { error: "untaken" };
      // each waits in a page of its own
      await Promise.all([
      took((window) => { comes(window, "new"); writes(window, "new"); }).then((said) => { expect(said).toBeNull(); }),
      // one that writes it by itself, a while later or otherwise, and the same text once more
      took((window) => { comes(window, "new"); setTimeout(() => { writes(window, "New"); }, 150); }).then((said) => { expect(said).toBeNull(); }),
      took((window) => { comes(window, "old"); }).then((said) => { expect(said).toBeNull(); }),
      // one that keeps it out, whatever it has said elsewhere or changed before
      took((window) => { comes(window, "new"); }).then((said) => { expect(said).toEqual(untaken); }),
      took((window) => { comes(window, "new"); (it(window).nextElementSibling as unknown as { textContent: string }).textContent = "Too long"; }).then((said) => { expect(said).toEqual(untaken); }),
      took((window) => { writes(window, "before"); comes(window, "new"); }).then((said) => { expect(said).toEqual(untaken); }),
      // or puts back what it had
      took((window) => { comes(window, "new"); writes(window, "new"); setTimeout(() => { writes(window, "old"); }, 5); }).then((said) => { expect(said).toEqual(untaken); }),
      ]);
    }
  });

  it("is judged by the part of an editor that it is for, and by all of that where the editor has made the part anew", async () => {
    const took = async (text: (window: Window) => void) => { const { said, left } = await replaces(`<div id="editor" contenteditable=""><p id="it">old</p><p id="two">two</p></div>`, { click: "#editor", text }); return [said, left]; };
    const comes = (window: Window, data: string): void => { window.document.querySelector("#it")!.dispatchEvent(Object.assign(new window.Event("beforeinput", { bubbles: true }), { data })); };
    await Promise.all([
    took((window) => { comes(window, "new"); window.document.querySelector("#two")!.textContent = "else"; }).then((said) => { expect(said).toEqual([{ error: "untaken" }, undefined]); }),
    took((window) => { comes(window, "new"); window.document.querySelector("#editor")!.innerHTML = "<p>new</p><p>two</p>"; }).then((said) => { expect(said).toEqual([null, false]); }),
    took((window) => { comes(window, "old"); window.document.querySelector("#editor")!.innerHTML = "<p>old</p><p>two</p>"; }).then((said) => { expect(said).toEqual([null, false]); }),
    took((window) => { comes(window, "new"); window.document.querySelector("#editor")!.innerHTML = "<p>old</p><p>two</p>"; }).then((said) => { expect(said).toEqual([{ error: "untaken" }, undefined]); }),
    // also where something else in it has changed with that, or it had such a text beside it before
    took((window) => { comes(window, "new"); window.document.querySelector("#editor")!.innerHTML = "<p>old</p><p>Too long</p>"; }).then((said) => { expect(said).toEqual([{ error: "untaken" }, undefined]); }),
    took((window) => { comes(window, "two"); window.document.querySelector("#editor")!.innerHTML = "<p>old</p><p>two</p>"; }).then((said) => { expect(said).toEqual([{ error: "untaken" }, undefined]); }),
    took((window) => { comes(window, "two"); window.document.querySelector("#editor")!.innerHTML = "<p>two</p><p>two</p>"; }).then((said) => { expect(said).toEqual([null, false]); }),
    ]);
  });

  it("is the one that was kept by its node, for that replacement alone, and none of an earlier read", async () => {
    const window = new Window();
    try {
      const { document } = window;
      document.body.innerHTML = `<input id="one"><input id="two" type="date">`;
      const [one, two] = document.querySelectorAll("input"), world = createContext({ document, innerWidth: 100, innerHeight: 100, getComputedStyle: () => ({}), one, two });
      for (const input of [one!, two!]) Object.assign(input, { getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }), scrollIntoView: () => undefined });
      document.elementFromPoint = () => one as never;
      const keeps = (which: string, id: string): unknown => runInContext(`(${String(keepFieldScript(id))}).call(${which})`, world), looks = (id: string): unknown => runInContext(String(replaceFieldScript(null, "@tree", "", "doc", id, "looks")), world);
      runInContext(`globalThis.__ovisBrowserRefs = { snapshot: "before", document: "doc", elements: new Map([["@tree", one], ["@e1", one]]) }`, world);
      keeps("one", "a");
      expect(await looks("a")).toMatchObject({ x: 5, y: 5 });
      expect(await looks("a")).toEqual({ error: "not_found" });
      keeps("one", "a");
      expect(await looks("b")).toEqual({ error: "not_found" });
      keeps("two", "c");
      expect(await looks("c")).toMatchObject({ error: "unsupported" });
    } finally { window.close(); }
  });

  it("lets the text in only where all is marked still as it comes, and leaves alone what a person writes", async () => {
    for (const [html, moves] of [
      [`<input id="it" value="old">`, ({ document }: Window) => { (document.querySelector("#it") as unknown as HTMLInputElement).setSelectionRange(0, 0); }],
      [`<div id="it" contenteditable="">old</div>`, ({ document }: Window) => { document.getSelection()!.removeAllRanges(); }],
    ] as const) for (const [person, moved, stopped] of [[false, false, false], [false, true, true], [true, true, false]] as const) {
      let event!: Event, heard = 0;
      await replaces(html, { text: (window) => {
        const it = window.document.querySelector("#it")!;
        it.addEventListener("beforeinput", () => { heard += 1; });
        if (moved) moves(window);
        if (person) it.dispatchEvent(new window.Event("keydown", { bubbles: true }));
        event = Object.assign(new window.Event("beforeinput", { bubbles: true, cancelable: true }), { data: "new" }) as never;
        it.dispatchEvent(event as never);
      } });
      expect([html, person, moved, event.defaultPrevented, heard]).toEqual([html, person, moved, stopped, stopped ? 0 : 1]);
    }
  });

  it("lets the text into no other field that has the keyboard as it comes", async () => {
    let event!: Event;
    expect((await replaces(`<input id="it" value="old"><input id="other" value="else">`, { text: (window) => {
      event = Object.assign(new window.Event("beforeinput", { bubbles: true, cancelable: true }), { data: "new" }) as never;
      window.document.querySelector("#other")!.dispatchEvent(event as never);
    } })).said).toEqual({ error: "untaken" });
    expect(event.defaultPrevented).toBe(true);
  });

  it("has not taken what differs from what it has by spaces alone", async () => {
    const took = async (data: string, writes?: string) => (await replaces(`<pre id="it" contenteditable="">run()</pre>`, { text: (window) => {
      const it = window.document.querySelector("#it")!;
      it.dispatchEvent(Object.assign(new window.Event("beforeinput", { bubbles: true }), { data }));
      if (writes !== undefined) it.textContent = writes;
    } })).said;
    expect(await Promise.all([took("    run()"), took("run()\n\n"), took("    run()", "    run()"), took("run()")])).toEqual([{ error: "untaken" }, { error: "untaken" }, null, null]);
  });

  it("has not taken a text that stands beside the old one", async () => {
    // happy-dom leaves a break out of what it calls innerText
    const clicks = ({ document }: Window): void => { const it = document.querySelector("#it")!; if (it.localName !== "input") Object.defineProperty(it, "innerText", { get: () => it.textContent }); };
    const took = async (html: string, has: string) => (await replaces(html, { clicks, text: (window) => {
      const it = window.document.querySelector("#it") as unknown as HTMLInputElement;
      it.dispatchEvent(Object.assign(new window.Event("beforeinput", { bubbles: true }), { data: "new" }) as never);
      if (it.localName === "input") it.value = has; else it.textContent = has;
    } })).said;
    for (const html of [`<input id="it" value="old">`, `<div id="it" contenteditable="">old</div>`]) expect(await Promise.all([took(html, "oldnew"), took(html, "newold"), took(html, "new")])).toEqual([{ error: "untaken" }, { error: "untaken" }, null]);
    expect(await took(`<input id="it" value="">`, "new")).toBeNull();
    // an editor may put it anywhere into that, while a field draws something of its own around a text
    const editor = (had: string): string => `<pre id="it" contenteditable="">${had}</pre>`;
    expect(await Promise.all(([["old", "old\nnew"], ["old", "new\n\nold"], ["old", "onewld"], ["one\ntwo", "one\nnew\ntwo"]] as const).map(async ([had, has]) => [has, (await took(editor(had), has))?.error]))).toEqual(["old\nnew", "new\n\nold", "onewld", "one\nnew\ntwo"].map((has) => [has, "untaken"]));
    expect(await Promise.all([took(editor("old"), "new!"), took(`<input id="it" value="+82">`, "+82 new")])).toEqual([null, null]);
  });

  it("has not taken a text of which it keeps the beginning alone, but one that it writes in its own way", async () => {
    const took = async (data: string, has: string, html = `<input id="it" value="old">`) => (await replaces(html, { text: (window) => {
      const it = window.document.querySelector("#it") as unknown as HTMLInputElement;
      it.dispatchEvent(Object.assign(new window.Event("beforeinput", { bubbles: true }), { data }) as never);
      if (it.localName === "input") it.value = has; else it.textContent = has;
    } })).said;
    const editor = `<div id="it" contenteditable="">old</div>`, short = `<input id="it" maxlength="4" value="old">`;
    expect(await Promise.all([took("abcd", "abc", editor), took("abc", "Abc", editor), took("abcde", "ABCD", short), took("abcd ", "abcd", short), took("abcd", "ABCD", short)])).toEqual([{ error: "cut" }, null, { error: "cut" }, { error: "cut" }, null]);
    expect(await Promise.all([took("abcd", "abc"), took("abcd", ""), took("1234", "12-34"), took("abc ", "abc"), took("abc", "ABC")])).toEqual([{ error: "cut" }, { error: "cut" }, null, null, null]);
  });

  it("says by then where the keyboard is, and never calls it by what is written there", async () => {
    const it = ({ document }: Window) => document.querySelector("#it")!, editor = `<div id="it" contenteditable="">old</div>`;
    const stays = await replaces(editor, { text: (window) => { it(window).textContent = "private"; } }), shuts = await replaces(editor, { text: (window) => { it(window).textContent = "private"; it(window).setAttribute("contenteditable", "false"); } });
    expect([stays.said, stays.left, shuts.said, shuts.name]).toEqual([null, false, null, undefined]);
    expect((await replaces(`<input id="it" value="old">`, { text: (window) => { (it(window) as unknown as HTMLInputElement).value = "new"; it(window).remove(); } })).left).toBe(true);
  });

  it("has all of its lines marked, but for the break that ends one with something in it", async () => {
    const only = ({ document }: Window): void => {
      const walk = document.createTreeWalker(document.querySelector("#it")!, 4), text = walk.nextNode()!, marks = document.getSelection()!, range = document.createRange();
      range.selectNodeContents(text);
      marks.removeAllRanges();
      marks.addRange(range);
    };
    for (const [html, error] of [["<br><br>old", "unmarked"], ["<p><br></p><p>old</p>", "unmarked"], ["old<br><br>", "unmarked"], ["<p>old<br></p>", null], ["<b>old<br></b><br>", "unmarked"]] as const) {
      expect([html, (await replaces(`<div id="it" contenteditable="">${html}</div>`, { turn: only })).said]).toEqual([html, error && { error }]);
    }
  });

  it("has all of its text marked, spaces too where they show", async () => {
    const from = (start: number) => ({ document }: Window): void => {
      const text = document.querySelector("#it")!.firstChild!, marks = document.getSelection()!, range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, text.textContent!.length);
      marks.removeAllRanges();
      marks.addRange(range);
    };
    expect((await replaces(`<pre id="it" contenteditable="">  old</pre>`, { turn: from(2) })).said).toEqual({ error: "unmarked" });
    expect((await replaces(`<pre id="it" contenteditable="">  old</pre>`)).said).toBeNull();
    expect((await replaces(`<div id="it" contenteditable="">  old</div>`, { turn: from(2) })).said).toBeNull();
    expect((await replaces(`<div id="it" contenteditable="">  old</div>`, { turn: from(3) })).said).toEqual({ error: "unmarked" });
  });

  it("is marked whole, where it has the keyboard itself", async () => {
    expect(await replaces(`<input id="it" value="old text">`)).toMatchObject({ said: null, marked: "0-8" });
    expect(await replaces(`<textarea id="it">old text</textarea>`, { named: false })).toMatchObject({ said: null, marked: "0-8" });
    expect((await replaces(`<input id="it" value="old"><input id="other">`, { click: "#other" })).said).toEqual({ error: "elsewhere" });
    expect((await replaces(`<input id="it" readonly value="old">`)).said).toEqual({ error: "readonly" });
  });

  it("is marked alone where it is a part of an editor", async () => {
    expect(await replaces(`<div id="editor" contenteditable=""><p id="it">old one</p><p>old two</p></div>`, { click: "#editor" })).toMatchObject({ said: null, marked: "old one" });
    expect((await replaces(`<div id="it" contenteditable="">old</div><div id="other" contenteditable="">else</div>`, { click: "#other" })).said).toEqual({ error: "elsewhere" });
  });
});

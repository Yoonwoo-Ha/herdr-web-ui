// What an agent does in a page of a real Chrome is waited for: what it is to press, the page that this leads to, and more of a list. It
// reads and uses frames of this site and another one, and what stands in shadow roots. In the browser of Ovis, and as the person's own
// behind the real gate.
//
//   bun scripts/check.ts run bun scripts/browser-waits-live.ts [ovis | own]
//
// Exits 1 when a check fails.
import assert from "node:assert/strict";
import type { ControlledPage } from "../apps/host/services/browser/controlled-page.ts";
import type { ActionResult, AgentAction, PageElement, PageRead } from "../packages/protocol/browser-control.ts";
import { ELEMENT_REFUSALS, PAGE_REFUSALS } from "../packages/protocol/browser-panel.ts";
import { agentOf, inBrowsers, until } from "./live-browsers.ts";

let hits: string[] = [];
/** A page that is asked for, which comes only once somebody lets it. */
let slow = { asked: 0, comes: Promise.withResolvers<void>() };
const html = (title: string, body: string): Response => new Response(`<!doctype html><meta charset="utf-8"><title>${title}</title>${body}`, { headers: { "content-type": "text/html; charset=utf-8" } });
/** Has the server hear of a press. */
const tells = (what: string): string => `onclick="fetch('/hit?${what}-'+event.isTrusted)"`;
const PAGES: Record<string, () => Response | Promise<Response>> = {
  "/late": () => html("late", `<div id="r"></div><script>setTimeout(() => { r.innerHTML = \`<button id="go" ${tells("late")}>Go</button>\`; }, 800)</script>`),
  "/covered": () => html("covered", `<button id="go" ${tells("covered")}>Go</button><div id="c" style="position: fixed; inset: 0; background: #fff">Loading</div><script>setTimeout(() => c.remove(), 700)</script>`),
  "/disabled": () => html("disabled", `<button id="go" disabled ${tells("disabled")}>Go</button><script>setTimeout(() => { go.disabled = false; }, 600)</script>`),
  "/moves": () => html("moves", `<style>#d { position: fixed; inset: 0 auto 0 0; width: 300px; transform: translateX(900px); transition: transform .5s linear } #d.o { transform: none }</style><button id="open" onclick="d.classList.add('o')">Open</button><div id="d"><button id="go" style="margin-top: 200px; width: 10px; height: 10px; padding: 0" ${tells("moves")}></button></div>`),
  "/never": () => html("never", `<button id="off" disabled>Off</button><button id="hidden" style="display: none">Hidden</button><div style="position: relative; width: 100px; height: 30px"><button id="under" style="width: 100px; height: 30px">Under</button><div style="position: absolute; inset: 0; background: #eee">x</div></div>`),
  "/form": () => html("form", `<form action="/slow"><input id="q" name="q"><button id="go">Send</button></form>`),
  "/slow": async () => { slow.asked += 1; await slow.comes.promise; return html("slow", "<p>Your   order\nis here</p>"); },
  "/later": () => html("later", `<button id="go" onclick="setTimeout(() => { location.href = '/slow'; }, 300)">Go</button>`),
  "/endless": () => html("endless", `<p>There</p><img src="/hang">`),
  "/hang": () => new Promise(() => undefined),
  "/file": () => new Response("a,b", { headers: { "content-disposition": "attachment; filename=a.csv" } }),
  "/links": () => html("links", `<a id="file" href="/file">File</a><button id="address" onclick="history.pushState({}, '', '/address'); document.title = 'address'">Address</button><a id="window" href="/slow" target="_blank">Window</a><svg width="60" height="20"><a id="drawn" href="/slow"><text y="15">Drawn</text></a></svg>`),
  "/card": () => html("card", `<div style="height: 900px">Card form</div><input aria-label="Card number"><select aria-label="Year"><option>2026<option>2027</select><button onclick="fetch('/hit?pays-' + [event.isTrusted, document.querySelector('input').value, document.querySelector('select').value].join('-'))">Pay now</button>`),
  "/parts": () => html("parts", `<x-box><b slot="s">Slotted words</b></x-box><div style="height: 1500px"></div><iframe src="/card" style="border: 7px solid; padding: 3px" width="400" height="200"></iframe><iframe src="http://localhost:${site.port}/card" width="400" height="200" style="transform: scale(.8)"></iframe>
<script>customElements.define("x-box", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = \`<p>Shadow words</p><slot name="s"></slot><button ${tells("shadow")}>Shadow button</button>\`; } })</script>`),
  "/fields": () => html("fields", `<input id="q" style="width: 200px; font: 16px monospace" value="ABCDEFGHIJKLMNOPQRST"><input id="n" value="1" onfocus="this.select()"><div id="e" contenteditable style="height: 60px">one two</div>`),
  "/feed": () => html("feed", `<div id="l"></div><script>let n = 0, busy = false;
const more = () => { for (let i = 0; i < 20; i++) { n++; l.insertAdjacentHTML("beforeend", '<article style="height: 90px"><h2>Post ' + n + '</h2><a href="/p/' + n + '">Open</a></article>'); } };
more();
addEventListener("scroll", () => { if (busy || n >= 100 || innerHeight + scrollY < document.documentElement.scrollHeight - 50) return; busy = true; setTimeout(() => { more(); busy = false; }, 250); });</script>`),
};
const site = Bun.serve({
  hostname: "127.0.0.1", port: 0, idleTimeout: 30,
  async fetch(request): Promise<Response> {
    const { pathname, search } = new URL(request.url);
    if (pathname !== "/hit") return await PAGES[pathname]?.() ?? new Response("none", { status: 404 });
    hits.push(search.slice(1));
    return new Response();
  },
});
let failed = 0;

async function goes(browser: string, page: ControlledPage, own: boolean): Promise<void> {
  const check = async (name: string, run: () => Promise<string | void>): Promise<void> => {
    const began = performance.now();
    try { console.log(`ok: ${browser}: ${name} (${await run() ?? `${Math.round(performance.now() - began)} ms`})`); } catch (error) { failed += 1; console.log(`FAIL: ${browser}: ${name}: ${error instanceof Error ? error.stack : String(error)}`); }
  };
  const act = agentOf(page, own), to = (path: string): Promise<ActionResult> => act({ kind: "navigate", url: `http://127.0.0.1:${site.port}${path}` });
  const read = async (more: Omit<Extract<AgentAction, { kind: "read" }>, "kind"> = {}): Promise<PageRead> => (await act({ kind: "read", ...more }) as { page: PageRead }).page;
  const click = (selector: string): Promise<ActionResult> => act({ kind: "click", selector });
  /** What comes of something that leads to the slow page: it says nothing before that is there. */
  const leads = async (does: () => Promise<ActionResult>): Promise<ActionResult> => {
    slow = { asked: 0, comes: Promise.withResolvers() };
    let answered = false;
    const said = does().finally(() => { answered = true; });
    await until("the next page is asked for", () => slow.asked > 0);
    assert.equal(answered, false);
    slow.comes.resolve();
    return said;
  };
  const hears = async (...all: string[]): Promise<void> => {
    await until(`the server hears ${all.join(", ")}`, () => hits.length >= all.length);
    assert.deepEqual(hits, all);
    hits = [];
  };

  await check("what is not there yet, is covered, is not of use yet or moves still is pressed once it can be", async () => {
    for (const path of ["late", "covered", "disabled"]) {
      await to(`/${path}`);
      await click("#go");
      await hears(`${path}-true`);
    }
    await to("/moves");
    await click("#open");
    await click("#go");
    await hears("moves-true");
  });
  await check("what never can be pressed says why", async () => {
    await to("/never");
    const { disabled: off, hidden, covered: under } = PAGE_REFUSALS;
    await Promise.all(Object.entries({ off, hidden, under, none: ELEMENT_REFUSALS.not_found }).map(([id, message]) => assert.rejects(click(`#${id}`), { message })));
  });
  await check("a form that is sent has led to its page by the time that this answers, by a press and by Enter", async () => {
    for (const sends of [() => click("#go"), () => act({ kind: "type", selector: "#q", text: "x", submit: true })]) {
      await to("/form");
      const done = await leads(sends);
      assert.deepEqual([done.kind, "title" in done && done.title, (await read()).text], ["done", "slow", "Your order is here"]);
    }
  });
  await check("a page that goes on by itself is waited for by its words, whatever stands between them", async () => {
    await to("/later");
    const done = await leads(async () => { await click("#go"); return act({ kind: "wait", for: { text: "your ORDER is" } }); });
    assert.equal("title" in done && done.title, "slow");
    await act({ kind: "wait", for: { url: "/slow" } });
    await act({ kind: "wait", for: { selector: "#go" }, gone: true });
    await assert.rejects(act({ kind: "wait", for: { selector: "p" }, gone: true, ms: 300 }), { message: PAGE_REFUSALS.not_gone });
    await assert.rejects(act({ kind: "wait", for: { text: "nothing of this" }, ms: 300 }), { message: PAGE_REFUSALS.not_there });
  });
  await check("a page that loads for ever can be used", async () => {
    const began = performance.now(), done = await to("/endless");
    assert.deepEqual(["loading" in done && done.loading, (await read()).text], [true, "There"]);
    assert.ok(performance.now() - began < 14_000);
  });
  await check("a press that leads to a file, to an address of this page or to a window says so", async () => {
    await to("/links");
    const file = await click("#file");
    assert.equal("title" in file && file.title, "links");
    const address = await click("#address");
    assert.match("url" in address ? address.url : "", /\/address$/);
    assert.match((await read()).elements.find(({ selector }) => selector === "#drawn")?.href ?? "", /\/slow$/);
    const window = await leads(() => click("#window"));
    assert.deepEqual(["window" in window && window.window, "title" in window && window.title], [true, "slow"]);
    await act({ kind: "close-window" });
  });
  await check("frames of this site and of another one, and shadow roots, are read and used as the page is", async () => {
    await to("/parts");
    const seen = await read(), of = (name: string, nth = 0): PageElement => seen.elements.filter((one) => one.name === name)[nth]!, named = ({ ref }: PageElement) => ({ ref: ref!, snapshot_id: seen.snapshot_id! });
    for (const words of ["Shadow words", "Slotted words", "--- frame 127.0.0.1:", "--- frame localhost:"]) assert.ok(seen.text.includes(words), words);
    for (const nth of [0, 1]) {
      await act({ kind: "type", ...named(of("Card number", nth)), text: `42${nth}` });
      await act({ kind: "select", ...named(of("Year", nth)), label: "2027" });
      await act({ kind: "click", ...named(of("Pay now", nth)) });
      await hears(`pays-true-42${nth}-2027`);
    }
    await act({ kind: "click", ...named(of("Shadow button")) });
    await hears("shadow-true");
    await act({ kind: "wait", for: { text: "card form" }, ms: 1_000 });
  });
  await check("a text goes to the end of what a field has, and a key is pressed with others held", async () => {
    await to("/fields");
    for (const id of ["q", "n", "e"]) await act({ kind: "type", selector: `#${id}`, text: "[new]" });
    const has = async (id: string): Promise<string | undefined> => { const { elements, text } = await read({ selector: id }); return elements[0]?.value ?? text; };
    // one that marks what it has as it gets the keyboard wants that replaced
    assert.deepEqual([await has("#q"), await has("#n"), await has("#e")], ["ABCDEFGHIJKLMNOPQRST[new]", "[new]", "one two[new]"]);
    await click("#q");
    for (const key of ["Control+a", "x", "Shift+b"]) await act({ kind: "press", key });
    assert.equal(await has("#q"), "xB");
  });
  await check("a list that grows as it is scrolled is gathered by one call", async () => {
    await to("/feed");
    const all = await act({ kind: "collect", items: "article", fields: { title: "h2", url: "a@href" }, limit: 1_000, scrolls: 100 });
    assert.equal(all.kind, "collected");
    const { rows, end } = all as Extract<ActionResult, { kind: "collected" }>;
    assert.deepEqual([rows.length, new Set(rows.map((row) => JSON.stringify(row))).size, end, rows.at(-1)], [100, 100, true, { title: "Post 100", url: `http://127.0.0.1:${site.port}/p/100` }]);
    await assert.rejects(act({ kind: "collect", items: "li[" }), { message: PAGE_REFUSALS.selector });
  });
}

try { await inBrowsers(goes); } finally { await site.stop(true); }
if (failed > 0) process.exit(1);

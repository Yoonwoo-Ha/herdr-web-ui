// An agent chooses from the lists of a page (browser.select) in a real Chrome: in the browser of Ovis, and as the person's own behind
// the real gate. The page has a list of React's that keeps its value itself, and others that ask something or cannot be used.
//
//   bun scripts/check.ts run bun scripts/browser-select-live.ts [ovis | own]
//
// Exits 1 when a check fails.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { does, type Doing } from "../apps/host/services/browser/agent-does.ts";
import type { ControlledPage } from "../apps/host/services/browser/controlled-page.ts";
import { DialogOpen } from "../apps/host/services/browser/page-dialogs.ts";
import { AgentBrowser } from "../apps/host/services/browser/headless-page.ts";
import { ownBrowser } from "../apps/host/services/browser/own-browser.ts";
import { Cdp } from "../packages/browser/cdp.ts";
import { Gate } from "../packages/browser/gate.ts";
import type { AgentAction, OptionChoice, PageRead } from "../packages/protocol/browser-control.ts";
import { ELEMENT_REFUSALS } from "../packages/protocol/browser-panel.ts";
import { chromePath } from "./chrome-path.ts";

async function until<T>(what: string, is: () => T | undefined | false): Promise<T> {
  for (const end = Date.now() + 15_000; ;) {
    const value = is();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > end) throw new Error(`it never was so: ${what}`);
    await Bun.sleep(20);
  }
}

const dir = mkdtempSync(join(tmpdir(), "select-live-")), port = join(dir, "own", "DevToolsActivePort");
await Bun.write(join(dir, "form.ts"), `
import { createElement as h, useState } from ${JSON.stringify(Bun.resolveSync("react", import.meta.dir))};
import { createRoot } from ${JSON.stringify(Bun.resolveSync("react-dom/client", import.meta.dir))};
const NAMES = [["", "Please choose"], ["kr", "\uB300\uD55C\uBBFC\uAD6D"], ["jp", "\u65E5\u672C"], ["fr", "France"]];
function Form() {
  const [country, setCountry] = useState(""), [stays] = useState("");
  const [both] = useState(["a", "b"]);
  const options = () => NAMES.map(([value, name]) => h("option", { key: value, value }, name));
  return h("form", null,
    h("label", null, "Country", h("select", { id: "country", value: country, onChange: (event) => { setCountry(event.target.value); globalThis.tell("react " + event.target.value); } }, options())),
    h("p", { id: "state" }, "state=" + country),
    h("label", null, "Stays", h("select", { id: "stays", value: stays, onChange: () => {} }, options())),
    h("select", { id: "both", multiple: true, value: both, onChange: () => {} }, ["a", "b", "c"].map((one) => h("option", { key: one }, one))));
}
createRoot(document.getElementById("root")).render(h(Form));
`);
const built = await Bun.build({ entrypoints: [join(dir, "form.ts")], target: "browser", define: { "process.env.NODE_ENV": '"production"' } }), script = await built.outputs[0]!.text();
const PAGE = `<!doctype html><meta charset="utf-8"><title>Lists</title><style>select { font-size: 16px; } #covers { position: relative; width: 200px; height: 40px; } #covers > * { position: absolute; inset: 0; }</style>
<div id="root"></div>
<select id="ends"><option>-</option><option>0</option><option>1</option></select><select id="later"><option>one</option><option>two</option></select><div><select id="anew"><option>one</option><option>two</option></select></div><div><select id="less"><option>one</option><option>two</option></select></div><select id="calm" aria-label="Asks no more"><option>one</option><option>two</option></select><button id="redraw">Redraw</button><button id="press">Press me</button><input id="write" aria-label="Write here"><div id="host"></div><div id="nameless"><select><option>one</option><option>two</option></select></div><select id="moves"><option>one</option><option>two</option></select><select id="warns"><option>one</option><option>two</option></select><input id="cv" type="file"><select id="leads"><option>one</option><option>two</option></select><select id="asks" aria-label="Asks"><option>one</option><option>two</option></select>
<select id="several" aria-label="Several" multiple><option value="a" selected>A</option><option value="b" selected>B</option><option value="c">C</option></select>
<select id="groups" aria-label="Groups"><option value="0">None</option><optgroup label="Asia"><option value="1">Same</option></optgroup><optgroup label="Europe" disabled><option value="2">Same</option><option value="3">Other</option></optgroup><option hidden value="4">Hidden</option></select>
<fieldset disabled><select id="off"><option>one</option><option>two</option></select></fieldset>
<div id="covers"><select id="under"><option>one</option><option>two</option></select><div style="background: #fff">Loading</div></div>
<select id="gone" style="display: none"><option>one</option><option>two</option></select><select id="unseen" style="visibility: hidden"><option>one</option><option>two</option></select>
<select id="long" aria-label="Long">${Array.from({ length: 300 }, (_, n) => `<option value="v${n}">Option ${n}</option>`).join("")}</select>
<div style="height: 3000px"></div><select id="far" aria-label="Far"><option>one</option><option>two</option></select>
<script>
  // one after the other, as they were
  let last = Promise.resolve();
  globalThis.tell = (what) => { last = last.then(() => fetch("/heard", { method: "POST", body: what })); };
  // before React has it, which may put it back
  for (const type of ["input", "change"]) addEventListener(type, ({ target: list }) => list.id !== "host" && tell(type + " " + list.id + " " + [...list.selectedOptions].map((one) => one.value)), true);
  later.addEventListener("change", () => setTimeout(() => { later.selectedIndex = 0; }, 5));
  anew.addEventListener("change", ({ target }) => setTimeout(() => { target.parentElement.innerHTML = target.outerHTML; }, 5));
  less.addEventListener("change", ({ target }) => setTimeout(() => { target.parentElement.innerHTML = '<select id="less"><option>one</option></select>'; }, 5));
  moves.addEventListener("focus", () => { moves.prepend(new Option("first " + moves.length)); });
  nameless.addEventListener("change", ({ target }) => setTimeout(() => { target.parentElement.innerHTML = target.outerHTML; }, 5));
  warns.addEventListener("focus", () => { alert("Careful"); }, { once: true });
  redraw.addEventListener("click", () => { const other = calm.cloneNode(true); other.prepend(new Option("zero")); calm.replaceWith(other); });
  press.addEventListener("mouseenter", () => tell("over"), { once: true });
  press.addEventListener("click", () => tell("pressed"));
  write.addEventListener("input", () => tell("wrote " + write.value));
  calm.addEventListener("change", () => tell("chose calm " + calm.value));
  host.attachShadow({ mode: "open" }).innerHTML = '<select aria-label="Shadow"><option>one</option><option>two</option></select>';
  host.shadowRoot.firstChild.addEventListener("change", ({ target }) => tell("chose shadow " + target.value));
  leads.addEventListener("change", () => { location.href = "/next"; });
  asks.addEventListener("change", () => tell("answered " + confirm("Sure?")));
  // what the page puts in the way of whoever sets it
  Object.defineProperty(far, "value", { get: () => "a lie", set: () => tell("stolen") });
</script><script type="module">${script.replaceAll("</script", "<\\/script")}</script>`;
let heard: string[] = [];
const site = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  async fetch(request): Promise<Response> {
    if (new URL(request.url).pathname !== "/heard") return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
    heard.push(await request.text());
    return new Response();
  },
});
let failed = 0;

async function goes(browser: string, page: ControlledPage, own: boolean): Promise<void> {
  const check = async (name: string, run: () => Promise<string | void>): Promise<void> => {
    try { console.log(`ok: ${browser}: ${name} ${await run() ?? ""}`); } catch (error) { failed += 1; console.log(`FAIL: ${browser}: ${name}: ${error instanceof Error ? error.stack : String(error)}`); }
  };
  const its: Doing = {
    turn: () => page, isIts: () => true, signal: new AbortController().signal, own, act: { secret: false, at: 0, knows: () => undefined, ends: () => undefined },
    hands: async () => "", saw: () => ({ width: 0, height: 0 }), seen: () => undefined, sends: () => undefined, did: () => undefined,
  };
  const act = (action: AgentAction) => does(action, its), read = async (selector?: string): Promise<PageRead> => {
    const result = await act({ kind: "read", ...selector !== undefined && { selector } });
    assert.equal(result.kind, "read");
    return (result as { page: PageRead }).page;
  };
  const select = async (id: string, option: OptionChoice) => {
    // an index is one of the latest read
    if ("index" in option) await read();
    return act({ kind: "select", selector: `#${id}`, ...option });
  };
  const list = async (id: string) => (await read()).elements.find(({ selector }) => selector === `#${id}`)!;
  const chosen = async (id: string): Promise<unknown[]> => (await read(`#${id}`)).elements[0]!.options!.filter(({ selected }) => selected).map(({ value }) => value);
  let ends = 0;
  /** What the page heard since, in its order, and nothing more: another list tells where that ends. */
  const hears = async (...all: string[]): Promise<void> => {
    const last = `change ends ${ends = 1 - ends}`;
    await select("ends", { label: String(ends) });
    await until(last, () => heard.includes(last));
    assert.deepEqual(heard.filter((one) => !one.includes(" ends ")), all);
    heard = [];
  };
  await page.navigate(`http://127.0.0.1:${site.port}/`);

  await check("a read tells the options of a list", async () => {
    const { options, name, more_options } = await list("country");
    assert.match(name, /^Country/);
    assert.deepEqual([options, more_options], [[{ index: 0, label: "Please choose", value: "", selected: true }, { index: 1, label: "\uB300\uD55C\uBBFC\uAD6D", value: "kr" }, { index: 2, label: "\u65E5\u672C", value: "jp" }, { index: 3, label: "France", value: "fr" }], undefined]);
    assert.deepEqual((await list("groups")).options, [{ index: 0, label: "None", value: "0", selected: true }, { index: 1, label: "Same", value: "1", group: "Asia" }, { index: 2, label: "Same", value: "2", group: "Europe", disabled: true }, { index: 3, label: "Other", value: "3", group: "Europe", disabled: true }]);
    const part = await list("long"), [all] = (await read("#long")).elements;
    assert.deepEqual([part.options!.length, part.more_options, all!.options!.length, all!.more_options], [50, 250, 300, undefined]);
    // a script of the page may write a list, too
    assert.equal((await list("off")).options!.length, 2);
  });
  await check("a list of React's has each choice in its state, by label, value, index and ref", async () => {
    await select("country", { label: "\uB300\uD55C\uBBFC\uAD6D".normalize("NFD") });
    await hears("input country kr", "change country kr", "react kr");
    assert.match((await read()).text, /state=kr/);
    await select("country", { value: "jp" });
    await hears("input country jp", "change country jp", "react jp");
    const { elements, snapshot_id } = await read(), { ref } = elements.find(({ selector }) => selector === "#country")!;
    await act({ kind: "select", ref: ref!, snapshot_id: snapshot_id!, index: 3 });
    await hears("input country fr", "change country fr", "react fr");
    assert.match((await read()).text, /state=fr/);
    // it has that already
    await select("country", { index: 3 });
    await hears();
    await read();
    await assert.rejects(act({ kind: "select", ref: ref!, snapshot_id: snapshot_id!, index: 0 }), { message: ELEMENT_REFUSALS.stale });
  });
  await check("a ref of the accessibility tree names a list too, also one in a shadow root", async () => {
    for (const [name, id] of [["Shadow", "shadow"], ["Asks no more", "calm"]] as const) {
      const { page: { snapshot, snapshot_id } } = await act({ kind: "read", accessibility: true }) as { page: PageRead };
      const ref = new RegExp(`(@e\\d+) [^\\n]*${name}`).exec(snapshot!)?.[1];
      assert.ok(ref, snapshot);
      await act({ kind: "select", ref, snapshot_id: snapshot_id!, label: "two" });
      await until("it heard", () => heard.includes(`chose ${id} two`));
      await assert.rejects(act({ kind: "select", ref, snapshot_id: "another", index: 0 }), { message: ELEMENT_REFUSALS.stale });
    }
    heard = [];
  });
  await check("a ref of the accessibility tree is pointed at, pressed and written into still", async () => {
    const at = async (name: string) => {
      const { page: { snapshot, snapshot_id } } = await act({ kind: "read", accessibility: true }) as { page: PageRead }, ref = new RegExp(`(@e\\d+) [^\\n]*${name}`).exec(snapshot!)?.[1];
      assert.ok(ref, snapshot);
      return { ref, snapshot_id: snapshot_id! };
    };
    await act({ kind: "hover", ...await at("Press me") });
    await act({ kind: "click", ...await at("Press me") });
    await act({ kind: "type", ...await at("Write here"), text: "Kim" });
    await until("it heard all", () => heard.includes("wrote Kim"));
    assert.deepEqual(heard.filter((one) => /^(?:over|pressed|wrote)/.test(one)), ["over", "pressed", "wrote Kim"]);
    heard = [];
  });
  await check("a list that React puts back is said not to have kept it", async () => {
    await assert.rejects(select("stays", { value: "kr" }), { message: ELEMENT_REFUSALS.kept });
    assert.deepEqual(await chosen("stays"), [""]);
    await hears("input stays kr", "change stays kr");
    // nor the others that it was to replace
    await assert.rejects(select("both", { value: "a" }), { message: ELEMENT_REFUSALS.kept });
    assert.deepEqual(await chosen("both"), ["a", "b"]);
    await hears("input both a", "change both a");
  });
  await check("a list that puts another one back a moment later is said so too, also where it is another element by then", async () => {
    for (const id of ["later", "anew", "less"]) {
      await assert.rejects(select(id, { label: "two" }), { message: ELEMENT_REFUSALS.kept }, id);
      await hears(`input ${id} two`, `change ${id} two`);
      assert.deepEqual(await chosen(id), ["one"]);
    }
    await assert.rejects(act({ kind: "select", selector: "#nameless select", label: "two" }), { message: ELEMENT_REFUSALS.kept });
    await hears("input  two", "change  two");
  });
  await check("where several can be chosen it is the only one", async () => {
    await select("several", { value: "c" });
    await hears("input several c", "change several c");
    assert.deepEqual([await chosen("several"), (await list("several")).multiple], [["c"], true]);
  });
  await check("one far down is brought into view, and nothing of the page stands in the way of it", async () => {
    await select("far", { label: "two" });
    await hears("input far two", "change far two");
    assert.deepEqual(await chosen("far"), ["two"]);
  });
  await check("what nobody could use is refused, each in its own words, and stays", async () => {
    for (const [id, option, why] of [
      ["off", { label: "two" }, "disabled"], ["under", { label: "two" }, "covered"], ["gone", { label: "two" }, "hidden"], ["unseen", { label: "two" }, "hidden"], ["none", { label: "two" }, "not_found"], ["state", { label: "two" }, "not_select"],
      ["groups", { value: "3" }, "option_disabled"], ["groups", { label: "Same" }, "ambiguous"], ["groups", { value: "4" }, "no_option"], ["groups", { label: "Nowhere" }, "no_option"], ["groups", { index: 99 }, "no_option"],
    ] as const) await assert.rejects(select(id, option), { message: ELEMENT_REFUSALS[why] }, id + why);
    await hears();
  });
  await check("nothing is chosen once the person has the page, though it was on its way", async () => {
    // it is asked as the action begins, and twice for each script: as that goes on its way, and right before it is there
    for (const nth of [3, 5]) {
      let asked = 0;
      const taken: Doing = { ...its, turn: () => { if (++asked === nth) throw new Error("taken"); return page; } };
      await assert.rejects(does({ kind: "select", selector: "#country", index: 0 }, taken), { message: "taken" });
      assert.deepEqual(await chosen("country"), ["fr"]);
      await hears();
    }
  });
  await check("a dialog that opens as the list gets the keyboard keeps it from being chosen, also once a person has answered that", async () => {
    await assert.rejects(select("warns", { label: "two" }), DialogOpen);
    assert.equal(await page.answer(page.dialog()!.id, true), true);
    assert.deepEqual(await chosen("warns"), ["one"]);
    await hears();
  });
  await check("a place in a list is that of the read, though the page puts another one there as the list gets the keyboard", async () => {
    const { elements, snapshot_id } = await read(), { ref } = elements.find(({ selector }) => selector === "#moves")!;
    await assert.rejects(act({ kind: "select", ref: ref!, snapshot_id: snapshot_id!, index: 1 }), { message: ELEMENT_REFUSALS.changed });
    await list("ends").then(() => select("ends", { index: 0 }));
    await assert.rejects(select("moves", { index: 1 }), { message: ELEMENT_REFUSALS.changed });
    await hears();
  });
  await check("a place in a list is nothing in one that the page has drawn in its stead since", async () => {
    await read();
    await act({ kind: "click", selector: "#redraw" });
    await assert.rejects(act({ kind: "select", selector: "#calm", index: 1 }), { message: ELEMENT_REFUSALS.changed });
    await select("calm", { index: 1 });
    assert.deepEqual(await chosen("calm"), ["one"]);
    heard = [];
  });
  await check("a field that asked for a file gets none once the agent goes on with a list", async () => {
    await act({ kind: "click", selector: "#cv" });
    await until("it asks for a file", () => page.file());
    const result = await select("later", { label: "one" });
    assert.deepEqual([(result as { file?: unknown }).file, page.file()], [undefined, undefined]);
    await hears();
  });
  await check("a dialog that it opens is its answer, and the page goes on once that is answered", async () => {
    const result = await select("asks", { label: "two" }), { dialog } = result as { dialog?: { id: string; says: string } };
    assert.equal(dialog?.says, "Sure?");
    await act({ kind: "answer-dialog", dialog: dialog.id, accept: true });
    await hears("input asks two", "change asks two", "answered true");
    assert.deepEqual(await chosen("asks"), ["two"]);
  });
  await check("it takes a moment", async () => {
    const began = performance.now();
    for (let n = 0; n < 20; n++) await select("long", { value: `v${100 + n}` });
    return `(${((performance.now() - began) / 20).toFixed(1)} ms each)`;
  });
  await hears(...Array.from({ length: 20 }, (_, n) => [`input long v${100 + n}`, `change long v${100 + n}`]).flat());
  await check("one for which the page goes elsewhere is done", async () => {
    await select("leads", { label: "two" });
    await until("the next page", () => page.url().endsWith("/next"));
  });
}

process.env["OVIS_CHROME_PATH"] ||= chromePath();
process.env["OVIS_BROWSER_NO_SANDBOX"] ||= "1";
/** in both, or in the one that is named */
const only = process.argv[2];
const chrome = only === "ovis" ? undefined : spawn(chromePath(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "own")}`, "--no-first-run", "--no-sandbox", "about:blank"], { stdio: "ignore" });
try {
  if (chrome) {
    await until("Chrome is there", () => existsSync(port) && readFileSync(port, "utf8").includes("/devtools/"));
    const [number, path] = readFileSync(port, "utf8").trim().split("\n"), socket = new WebSocket(`ws://127.0.0.1:${number}${path}`);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const there = new Cdp((message) => { socket.send(JSON.stringify(message)); });
    socket.onmessage = ({ data }) => { there.hears(String(data)); };
    const { gate, openPage } = ownBrowser({ mac: false, gate: (says) => new Gate(there, { named: () => true, leads: async () => true, came: () => true }, says, () => undefined, { made: new Map(), changed: () => undefined }) });
    assert.equal(await gate.begins(), true);
    const page = await openPage({ onFrame: () => undefined, onExit: () => undefined });
    page.looked(true);
    try { await goes("their own", page, true); } finally { page.close(); }
    await gate.closes();
    socket.close();
  }
  if (only !== "own") {
    const page = await new AgentBrowser(join(dir, "agent")).openPage({ onFrame: () => undefined, onExit: () => undefined });
    try { await goes("Ovis's", page, false); } finally { page.close(); }
  }
} finally {
  if (chrome) {
    chrome.kill();
    await new Promise((resolve) => { if (chrome.exitCode !== null || chrome.signalCode !== null) resolve(null); else chrome.once("exit", resolve); });
  }
  await site.stop(true);
  // it writes its profile as it closes
  await until("the browser of Ovis is closed", () => !lstatSync(join(dir, "agent", "SingletonLock"), { throwIfNoEntry: false }));
  rmSync(dir, { recursive: true, force: true });
}
if (failed > 0) process.exit(1);

/** The window behind this extension's button: an Ovis that is offered in the address of the page in front, and those that are connected. */
import "./jitless.ts";
import { codeOf, type Offer, offerIn } from "../../packages/browser/bridge.ts";
import { aside } from "../../packages/browser/cdp.ts";
import { whereIs } from "./near.ts";
import type { Failed, FromWindow, FromWorker, Shown } from "./said.ts";

type Word = "begin" | "how1" | "how2" | "how3" | "ask" | "gives" | "keeps" | "at" | "code" | "same" | "as" | "connect" | "notNow" | "reaching" | "here" | "far" | "away" | "pages" | "stop" | "leave" | Exclude<Failed, "unknown">;
const word = (name: Word, given?: string): string => chrome.i18n.getMessage(name, given === undefined ? [] : [given]);
/** Whatever is said by another side goes in as text. */
function el<Name extends keyof HTMLElementTagNameMap>(name: Name, more: Partial<HTMLElementTagNameMap[Name]> = {}, ...within: (Node | string)[]): HTMLElementTagNameMap[Name] {
  const made = Object.assign(document.createElement(name), more);
  made.append(...within);
  return made;
}

const page = document.querySelector("main")!;
/** Chrome ends the worker after a while in which nothing was said here either, and wakes it as somebody goes to it. */
const AGAIN_MS = 1_000;
let worker: chrome.runtime.Port | undefined;
function reaches(): chrome.runtime.Port {
  if (worker) return worker;
  const port = worker = chrome.runtime.connect();
  port.onMessage.addListener(hears);
  port.onDisconnect.addListener(() => {
    worker = undefined;
    takes?.("silent");
    setTimeout(reaches, AGAIN_MS);
  });
  return port;
}
const asks = (what: FromWindow): void => { reaches().postMessage(what); };
interface Offered { readonly offer: Offer; readonly at: string; readonly code: string }
/** What the page in front offers, for as long as they have not said no to it, or why it is none that they are asked about. */
let offered: Offered | "extension" | "public" | "silent" | undefined, connected: readonly Shown[] | undefined, isRead = false, takes: ((failed: Failed | null) => void) | undefined;

/** How the computer is called, until they call it otherwise. */
const COMPUTERS: readonly (readonly [RegExp, string])[] = [[/Mac/, "Mac"], [/Windows/, "Windows"], [/CrOS/, "Chromebook"], [/Linux/, "Linux"]];
const computer = COMPUTERS.find(([its]) => its.test(navigator.userAgent))?.[1] ?? "";

function begins(): Node[] { return [el("h1", {}, word("begin")), el("ol", {}, ...(["how1", "how2", "how3"] as const).map((how) => el("li", {}, word(how))))]; }

function offer({ offer, at, code }: Offered): Node[] {
  const name = el("input", { value: computer, maxLength: 60, required: true, spellcheck: false }), failed = el("p", { className: "failed", role: "alert" }), connect = el("button", { className: "first", type: "submit" }, word("connect")), not = el("button", { type: "button", onclick: () => { offered = undefined; shows(); } }, word("notNow"));
  const form = el("form", {
    onsubmit: (event) => {
      event.preventDefault();
      const waits = (is: boolean): void => {
        for (const one of [name, connect, not]) one.disabled = is;
        connect.textContent = word(is ? "reaching" : "connect");
      };
      failed.textContent = "";
      waits(true);
      takes = (why) => {
        takes = undefined;
        waits(false);
        if (why === null) offered = undefined;
        else failed.textContent = word(why === "unknown" ? "late" : why);
        if (why === null) shows();
      };
      asks({ do: "connect", offer, at, as: name.value.trim() || computer });
    },
  }, el("label", {}, word("as"), name), failed, el("div", { className: "does" }, not, connect));
  form.style.display = "grid";
  form.style.gap = "14px";
  return [
    el("h1", {}, word("ask", offer.name)), el("p", {}, word("gives")), el("p", {}, word("keeps")),
    el("dl", {}, el("div", {}, el("dt", {}, word("at")), el("dd", {}, at)), el("div", {}, el("dt", {}, word("code")), el("dd", { className: "code" }, code), el("p", { className: "dim" }, word("same")))), form,
  ];
}

function one({ key, name, at, is, why, isFar, pages }: Shown): Node {
  const state = is === "here" ? el("p", { className: "here" }, word(isFar ? "far" : "here")) : el("p", {}, word(why === "extension" || why === "ovis" ? why : is));
  return el("section", {}, el("h1", {}, name), el("p", { className: "dim" }, at), state, ...pages > 0 ? [el("p", {}, word("pages", String(pages)))] : [],
    el("div", { className: "does" }, ...pages > 0 ? [el("button", { type: "button", onclick: () => { asks({ do: "stop", key }); } }, word("stop"))] : [], el("button", { type: "button", onclick: () => { asks({ do: "leave", key }); } }, word("leave"))));
}

function shows(): void {
  // what they type there stays while something else changes
  if (!isRead || !connected || takes) return;
  const its = typeof offered === "object" ? offered : undefined;
  // one that is here by now needs none
  if (its && !connected.some(({ key, is }) => key === its.offer.key && is === "here")) return page.dataset["code"] === its.code ? undefined : is(offer(its), its.code);
  is([...typeof offered === "string" ? [el("p", { className: "failed", role: "alert" }, word(offered))] : [], ...connected.length > 0 ? connected.map(one) : begins()]);
}
function is(all: Node[], code = ""): void {
  page.dataset["code"] = code;
  page.replaceChildren(...all);
}

function hears(said: unknown): void {
  const told = said as FromWorker;
  if ("ovises" in told) connected = told.ovises;
  else takes?.(told.connected);
  shows();
}
reaches();
document.documentElement.lang = chrome.i18n.getUILanguage();
aside(async () => {
  // told of the page in front alone, as its person has pressed the button there
  const [{ url = "" } = {}] = await chrome.tabs.query({ active: true, currentWindow: true }), found = offerIn(url);
  if (found) {
    // they are not even asked about a site of the internet
    const { origin: at } = new URL(url), where = await whereIs(at);
    offered = where !== "near" ? where : found === "newer" ? "extension" : { offer: found, at, code: await codeOf(found) };
  }
  isRead = true;
  shows();
});

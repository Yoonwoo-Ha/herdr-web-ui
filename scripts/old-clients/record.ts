#!/usr/bin/env bun
/**
 * Records what a shipped client asks of a PC and what today's host answers, on a made-up PC (world.ts):
 *
 *   bun run check run -- bun scripts/old-clients/record.ts 0.5.19
 *
 * writes recordings/0.5.19.jsonl, which recordings.contract.test.ts plays back against the host of its checkout (the check
 * then says that a source changed: this one). First the client itself runs in a browser, then its own request functions
 * (calls.ts) and messages (frames.ts), and at last the addresses it puts together elsewhere (others.ts). It fails when the
 * client names a route that none of these asks for.
 */
import "../test-herdr.ts";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join as path } from "node:path";
import type { Page } from "playwright-core";
import { launchBrowser, withBrowserPage } from "../browser-page.ts";
import { tagTree } from "../tag-tree.ts";
import { type Args, CALLS } from "./calls.ts";
import { type Shipped, shippedClient } from "./client.ts";
import { FRAMES } from "./frames.ts";
import { LEFT_OUT, OTHERS } from "./others.ts";
import { join, type Shape, shapeOf } from "./shape.ts";
import { ANSWERS, answerOf, found, type Line, openPc, pathThere, type Request, send, SHIPPED } from "./visit.ts";

const COMMITS: Record<Shipped, string> = {
  "0.4.20": "c32bded266211f696be2afcd899107af4fc3b8de", "0.5.17": "7ebb01a41f053f16f92812e54d2b558cffd93cd2",
  "0.5.18": "1908de604fff591336e1bb6a01f81d8b3807a6ad", "0.5.19": "4f89e4a9521010953ed981c41ba93e6733f4ded4",
};
const version = process.argv[2] as Shipped;
if (!SHIPPED.includes(version)) throw new Error(`Name one of ${SHIPPED.join(", ")}`);

const client = await shippedClient(version);
const browser = await launchBrowser(["--no-sandbox"]);
const code = readdirSync(path(client, "assets")).filter((file) => file.endsWith(".js")).map((file) => readFileSync(path(client, "assets", file), "utf8")).join("\n");
const pc = await openPc(client);
const making = { ...pc.world, need: pc.need, subscription: pc.push.subscription };

// ── The lines of the step that runs ──
const lines: Line[] = [];
let asked: Request[] = [];
let sent: { sent: Record<string, unknown>; on: number }[] = [];
let came = new Map<string, { came: string; shape: Shape; on: number }>();
/** how many WebSockets were opened so far */
let sockets = 0;
let waiting: Promise<unknown>[] = [];
/** When something came that was new in this step, and the type of every message that came. */
let news = 0;
let answers = 0;
const errors: string[] = [];
const silent: string[] = [];
const types: string[] = [];

/** One line for a request that was made again; the last answer is the one the step leads to. `already`: how much the other PC had been asked before it. */
function heard(answered: Request, already = 0): void {
  answers++;
  const address = answered.request.split(" ")[1]!;
  const there = address.startsWith("/api/machines/") && pc.reached.slice(already).includes(pathThere(address));
  const request: Request = { ...answered, ...(there ? { there } : {}) };
  const key = (one: Request): string => JSON.stringify([one.request, one.headers, one.body]);
  if (!asked.some((one) => JSON.stringify(one) === JSON.stringify(request))) news = Date.now();
  asked = [...asked.filter((one) => key(one) !== key(request)), request];
}
/** What went over a WebSocket: the one opened last, or `on`. */
function frame(direction: "sent" | "came", data: string | ArrayBuffer | Buffer, on = sockets - 1): void {
  if (typeof data !== "string") return;
  const message = JSON.parse(data) as { type: string; pane_id?: string };
  if (direction === "came") {
    types.push(message.type);
    // an answer is one for the pane it was asked for
    const pane = Object.values(ANSWERS).includes(message.type) && "pane_id" in message ? { pane_id: `=${message.pane_id}` } : {};
    const key = `${on} ${message.type}`;
    const [known, shape] = [came.get(key)?.shape, { ...shapeOf(message) as object, ...pane }];
    const all = known === undefined ? shape : join(known, shape);
    if (JSON.stringify(all) !== JSON.stringify(known)) news = Date.now();
    came.set(key, { came: message.type, shape: all, on });
  } else {
    // of the acknowledgements of a terminal's output one will do, for the stream the output comes in then
    const ack = message.type === "pty-ack";
    if (!sent.some((one) => one.on === on && (ack ? one.sent["type"] === "pty-ack" && one.sent["pane_id"] === message.pane_id : JSON.stringify(one.sent) === data))) {
      sent.push({ sent: ack ? { ...message, stream_id: "{stream}" } : message, on });
    }
  }
}
/** The words of this run by their names: `w2:p1` is `{claude}`, as itself and as an address has it. */
function hide(text: string, names: Record<string, string>): string {
  for (const [name, value] of Object.entries(names).filter(([name]) => name !== "repo").sort(([, a], [, b]) => b.length - a.length)) {
    // a PC's id is told by itself; a terminal's may be a part of something longer
    const [before, after] = name === "machine" ? ["", ""] : ["(?<![\\w:]|%3A)", "(?![\\w:]|%3A)"];
    for (const form of new Set([value, encodeURIComponent(value)])) text = text.replace(new RegExp(`${before}${RegExp.escape(form)}${after}`, "g"), `{${name}}`);
  }
  return text;
}

/** An alert of a question calls it `permission` where the question was read by then, else `input`: both are right. */
const alertOf = (shape: Shape): Shape => typeof shape === "object" && "kind" in shape ? { ...shape, kind: { either: ["=input", "=permission"] } } : shape;
/** A part of the visit: what it does, and all that comes of it until nothing new came for a while. */
async function step(name: string, run: () => Promise<unknown>, anew = false): Promise<void> {
  const pushed = pc.push.received.length;
  if (anew) pc.anew();
  await run();
  news = Date.now();
  for (const end = Date.now() + 8_000; Date.now() - news < 2_000 && Date.now() < end;) await Bun.sleep(50);
  await Promise.all(waiting);
  const asks = name.startsWith("Claude Code asks");
  const over = <T extends { on: number }>({ on, ...line }: T) => ({ ...line, ...(on === sockets - 1 ? {} : { on }) });
  const now: Line[] = [{ step: name, ...(asks ? { asks } : {}), ...(anew ? { anew } : {}) }, ...sent.map(over), ...asked, ...[...came.values()].map(over),
    ...pc.push.received.slice(pushed).map(({ payload }) => ({ pushed: alertOf(shapeOf(payload)) }))];
  // what is read again and answered as before is no news
  const before = new Set(lines.map((line) => JSON.stringify(line)));
  lines.push(...now.map((line) => JSON.parse(hide(JSON.stringify(line), pc.names())) as Line)
    .filter((line) => !("request" in line && line.request.startsWith("GET ") && before.has(JSON.stringify(line)))));
  [asked, sent, came, waiting] = [[], [], new Map(), []];
}

const headersOf = (headers: Headers | Record<string, string>): { headers?: Record<string, string> } => {
  const kept = [...new Headers(headers)].filter(([name]) => (name.startsWith("x-") && name !== "x-request-id") || name === "content-type");
  return kept.length === 0 ? {} : { headers: Object.fromEntries(kept) };
};
/** Asks as the client does, and writes it down. */
async function ask(address: string, init: RequestInit = {}): Promise<Response> {
  const already = pc.reached.length;
  const response = await fetch(new URL(address, pc.origin), init);
  const { body } = init;
  heard({
    request: `${init.method ?? "GET"} ${address}`, ...headersOf(new Headers(init.headers)),
    ...(typeof body === "string" ? { body: JSON.parse(body) } : body instanceof Blob ? { body: { base64: Buffer.from(await body.arrayBuffer()).toString("base64") } } : {}),
    status: response.status, answer: answerOf(await found(response.clone())),
  }, already);
  return response;
}

// ── The client in a browser ──
await pc.need("terminal");
await pc.need("selection");
async function visit(page: Page): Promise<void> {
  const press = (name: string | RegExp): Promise<void> => page.getByRole("button", { name, exact: true }).first().click({ timeout: 10_000 });
  await step("The page opens", async () => { await page.goto(pc.origin); await page.getByText("ovis-test-shop").first().waitFor(); });
  await step("Claude Code's terminal", () => page.getByText("ovis-test-shop").first().click());
  await step("Its chat", () => press("Chat"));
  await step("A message", async () => {
    const box = page.locator("textarea:visible").last();
    await box.fill("Try it twice");
    await box.press("Enter");
  });
  await step("Claude Code asks in the chat", () => pc.world.ask());
  await pc.need("prompt");
  await step("The answer", () => press(/^(1\.? ?)?Yes$/));
  await step("The files", () => press("Browse files"));
  // the files stand over the list
  await page.keyboard.press("Escape");
  await step("Another PC", async () => {
    await pc.need("machine");
    await page.getByText("Sam's laptop").first().waitFor();
    await page.locator("xpath=(//*[text()=\"Sam's laptop\"]/following::*[text()='ovis-test-shop'])[1]").click();
  });
  await step("The chat there", () => press("Chat"));
  await step("A message there", async () => {
    const box = page.locator("textarea:visible").last();
    await box.fill("Try it twice");
    await box.press("Enter");
  });
}
await withBrowserPage(browser, { width: 1280, height: 800, checkErrors: false, preserveSettings: true }, async ({ page }) => {
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("websocket", (socket) => {
    lines.push({ opened: hide(new URL(socket.url()).pathname + new URL(socket.url()).search, pc.names()) });
    const on = sockets++;
    socket.on("framesent", ({ payload }) => frame("sent", payload, on)).on("framereceived", ({ payload }) => frame("came", payload, on));
  });
  page.on("response", (response) => {
    const { pathname, search } = new URL(response.url());
    if (!pathname.startsWith("/api/") || response.status() === 304) return;
    const request = response.request();
    waiting.push((async () => {
      const type = response.headers()["content-type"] ?? "";
      const asIs = { method: request.method(), ...headersOf(await request.allHeaders()) };
      // a stream never ends for the browser, and of what the page gave up or did not read it keeps nothing: those are
      // asked once more, which for a request that changes something only `seen` bears
      const kept = type.startsWith("text/event-stream") ? null : await Promise.race([response.body().catch(() => null), Bun.sleep(5_000).then(() => null)]);
      if (kept === null && request.method() !== "GET" && !pathname.endsWith("/seen")) throw new Error(`No answer to ${request.method()} ${pathname}`);
      const answer = answerOf(await found(kept === null ? await fetch(response.url(), { ...asIs, body: request.postData() }) : new Response(new Uint8Array(kept), { headers: { "content-type": type } })));
      heard({ request: `${request.method()} ${pathname}${search}`, ...(asIs.headers ? { headers: asIs.headers } : {}), ...(request.postData() ? { body: request.postDataJSON() as unknown } : {}), status: response.status(), answer });
    })());
  });
  await visit(page);
});
await browser.close();
if (errors.length > 0) throw new Error(`The page failed: ${errors.join("; ")}`);
lines.push({ closed: true });

// ── Its own functions, by name ──
const entry = version === "0.4.20" ? "src/lib/api.ts" : "packages/sdk/host.ts";
const tree = await tagTree(`v${version}`, COMMITS[version], [entry]);
type Functions = Record<string, (...args: unknown[]) => unknown>;
const module = await import(path(tree.root, entry)) as Functions;
const functions: Functions = {};
/** and those of another PC's browser panels */
let panelsOf: (machine: string) => Functions = () => ({});
if (version === "0.4.20") {
  const local = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: string | URL | globalThis.Request, init?: RequestInit) => typeof input === "string" && input.startsWith("/") ? await ask(input, init) : await local(input, init), { preconnect: local.preconnect });
  Object.assign(functions, Object.fromEntries(Object.entries(module).filter(([, held]) => typeof held === "function" && !/^class\b/.test(String(held)))));
} else {
  const { http: _http, pcBrowser, ...groups } = module["createHostClient"]!({ fetch: ask }) as Record<string, Functions> & { pcBrowser?: typeof panelsOf };
  panelsOf = pcBrowser ?? panelsOf;
  // the browser panels' functions have short names: list, open, close
  for (const [group, held] of Object.entries(groups)) for (const [name, run] of Object.entries(held)) functions[group === "browser" ? `browser.${name}` : name] = run;
}
const unknown = Object.keys(functions).filter((name) => !(name in CALLS));
if (unknown.length > 0) throw new Error(`calls.ts says nothing of ${unknown.join(", ")}`);
/** The functions that may be told which PC they ask: calls.ts says "local", or they have a place for it and take this PC where nothing is said. */
const ofPc: string[] = [];
const call = async (name: string, run = functions[name]!, machine = "local"): Promise<void> => {
  const before = answers;
  const calling = async (): Promise<void> => {
    const args = [...await (CALLS[name] as Args)(making)];
    const said = args.indexOf("local");
    const place = said >= 0 ? said : /\((.*?)\)/s.exec(String(run))![1]!.split(", ").indexOf('machineId = "local"');
    if (place >= 0) args[place] = machine;
    if (place >= 0 && machine === "local") ofPc.push(name);
    await run(...args);
  };
  // a refusal is an answer too: it is written down like any other
  const late = await Promise.race([calling().then(() => false, () => false), Bun.sleep(8_000).then(() => true)]);
  if (late || answers === before) silent.push(name);
};

await step("Alerts are turned on", async () => { await call("registerPushSubscription"); await call("sendTestPush"); });
await step("Claude Code asks, and the alert goes out", () => pc.world.ask());

lines.push({ opened: "/ws" });
sockets++;
const socket = new WebSocket(pc.origin.replace("http", "ws") + "/ws");
socket.addEventListener("message", ({ data }) => frame("came", data as string));
await new Promise((resolve) => socket.addEventListener("open", resolve));
await step("The messages it did not send in the browser", async () => {
  for (const [type, make] of Object.entries(FRAMES)) {
    if (!new RegExp(`type:[\`"']${type}[\`"']`).test(code)) continue;
    const message = { type, ...make(pc.world.names) };
    frame("sent", JSON.stringify(message));
    await send(socket, message, () => types);
  }
});
await step("Its requests", async () => { for (const name of Object.keys(CALLS)) if (name in functions && typeof CALLS[name] !== "string") await call(name); });
const others = Object.entries(await OTHERS(making)).flatMap(([route, other]) => code.includes(`api/${route}`) ? [other] : []);
await step("Its requests to another PC", async () => {
  const machine = await pc.need("machine");
  for (const name of ofPc) await call(name, functions[name], machine);
  for (const [name, run] of Object.entries(panelsOf(machine))) await call(`browser.${name}`, run, machine);
  for (const [address] of others) if (address.includes("pane_id=")) await ask(address.replace("/api/", `/api/machines/${machine}/`));
}, true);
await step("Its other addresses", async () => { for (const other of others) await ask(...other); });
socket.close();
tree.remove();
await pc.stop();

// ── Every route it names is asked for, or left out for a reason ──
const named = new Set([...code.matchAll(/[`"'(}]\/?api\/([a-z][A-Za-z0-9/_-]*(?:\$\{[^}]*\}[A-Za-z0-9/_-]*)*)/g)].map(([, route]) => route!.replace(/\$\{[^}]*\}/g, "*").replace(/\/$/, "/*")));
const routes = new Set(lines.flatMap((line) => "request" in line ? [line.request.replace(/^\w+ \/api\/|\?.*$/g, "")] : []));
const isAsked = (name: string): boolean => [...routes].some((route) => new RegExp(`^${name.split("*").map(RegExp.escape).join(".*")}$`).test(route));
const missed = [...named].filter((name) => !(name in LEFT_OUT) && !isAsked(name)).sort();
console.log(`${version}: ${lines.length} lines, ${routes.size} routes`);
if (silent.length > 0) { console.error(`${version} asked nothing, or had no answer in time, in ${silent.join(", ")}`); process.exit(1); }
if (missed.length > 0) { console.error(`${version} names routes that nothing here asks for:\n  ${missed.join("\n  ")}`); process.exit(1); }
const folder = path(import.meta.dir, "recordings");
mkdirSync(folder, { recursive: true });
writeFileSync(path(folder, `${version}.jsonl`), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
process.exit(0);

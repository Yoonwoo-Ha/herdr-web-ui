// Files for a field of a page in the person's own Chrome, in a real Chrome behind the real gate: what is in them goes there in parts, for
// a person who picks them and for an agent, and no path of this PC is named to that Chrome.
//
//   bun scripts/check.ts run bun scripts/own-chrome-files-live.ts
//
// Exits 1 when a check fails.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clicked } from "../apps/host/services/browser/page-input.ts";
import { DialogOpen } from "../apps/host/services/browser/page-dialogs.ts";
import { ownBrowser } from "../apps/host/services/browser/own-browser.ts";
import { TooLarge } from "../apps/host/services/browser/page-file-parts.ts";
import { Cdp } from "../packages/browser/cdp.ts";
import { Gate } from "../packages/browser/gate.ts";
import type { PageFile } from "../packages/protocol/browser-control.ts";
import { chromePath } from "./chrome-path.ts";
import { formSite } from "./form-site.ts";

async function until<T>(what: string, is: () => T | undefined | false): Promise<T> {
  for (const end = Date.now() + 15_000; ;) {
    const value = is();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > end) throw new Error(`it never was so: ${what}`);
    await Bun.sleep(20);
  }
}

const dir = mkdtempSync(join(tmpdir(), "own-files-")), form = formSite(), port = join(dir, "profile", "DevToolsActivePort");
const chrome = spawn(chromePath(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "profile")}`, "--no-first-run", "--no-sandbox", "about:blank"], { stdio: "ignore" });
let failed = 0;
const check = async (name: string, run: () => Promise<string | void>): Promise<void> => {
  try { console.log(`ok: ${name} ${await run() ?? ""}`); } catch (error) { failed += 1; console.log(`FAIL: ${name}: ${error instanceof Error ? error.stack : String(error)}`); }
};
try {
  await until("Chrome is there", () => existsSync(port) && readFileSync(port, "utf8").includes("/devtools/"));
  const [number, path] = readFileSync(port, "utf8").trim().split("\n"), socket = new WebSocket(`ws://127.0.0.1:${number}${path}`), sent: string[] = [];
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const there = new Cdp((message) => { const text = JSON.stringify(message); sent.push(text); socket.send(text); });
  socket.onmessage = ({ data }) => { there.hears(String(data)); };
  const { gate, openPage } = ownBrowser({ mac: false, gate: (says) => new Gate(there, { named: () => true, leads: async () => true, came: () => true }, says, () => undefined, { made: new Map(), changed: () => undefined }) });
  assert.equal(await gate.begins(), true);
  const page = await openPage({ onFrame: () => undefined, onExit: () => undefined });
  page.looked(true);
  const cv = join(dir, "이력서.pdf"), large = join(dir, "large.pdf"), text = "가나다 ".repeat(90_000);
  await Bun.write(cv, "on the PC");
  await Bun.write(large, text);
  /** Presses the field, and what it asks for then. */
  const asks = async (y = 580): Promise<PageFile> => {
    await page.input(clicked(60, y));
    await page.look();
    return until("it asks for a file", () => page.file());
  };
  const comes = async (what: string): Promise<void> => { const { length } = form.said; await until(what.slice(0, 80), () => form.said.slice(Math.max(0, length - 1)).includes(what)); };
  await page.navigate(form.url);

  await check("what a person picks gets there", async () => {
    const { id, takes, many } = await asks();
    assert.deepEqual([takes, many], [".pdf", true]);
    assert.equal(await page.gives(id, [cv], () => undefined), true);
    await comes("cv 이력서.pdf says on the PC");
    assert.equal(page.file(), undefined);
  });
  await check("what an agent gives gets there, several at once and in many parts", async () => {
    const { id } = await asks(), began = performance.now();
    assert.equal(await page.gives(id, [cv, large], () => undefined, new AbortController().signal), true);
    const ms = Math.round(performance.now() - began);
    await comes(`cv 이력서.pdf says on the PC, large.pdf says ${text}`);
    return `(${Buffer.byteLength(text)} bytes in ${ms} ms)`;
  });
  await check("a field in a frame of another site gets one", async () => {
    const { id, from } = await asks(530);
    assert.match(from, /^localhost/);
    assert.equal(await page.gives(id, [cv], () => undefined, new AbortController().signal), true);
    await comes("beside 이력서.pdf says on the PC");
  });
  await check("one that is too large is said to be, and the field asks still", async () => {
    const { id } = await asks(), huge = join(dir, "huge.pdf");
    await Bun.write(huge, new Uint8Array(33 * 1024 * 1024));
    await assert.rejects(page.gives(id, [huge], () => undefined), TooLarge);
    assert.equal(page.file()?.id, id);
  });
  await check("one of 32 MB gets there", async () => {
    const { id } = await asks(), most = join(dir, "most.pdf"), bytes = new Uint8Array(32 * 1024 * 1024).fill(97);
    await Bun.write(most, bytes);
    const began = performance.now();
    assert.equal(await page.gives(id, [most], () => undefined), true);
    const ms = Math.round(performance.now() - began);
    await until("it has read it", () => (form.said.at(-1)?.length ?? 0) > bytes.length);
    return `(in ${ms} ms)`;
  });
  await check("an agent whose turn is over gives none", async () => {
    const { id } = await asks(), stop = new AbortController(), { length } = form.said;
    stop.abort();
    assert.equal(await page.gives(id, [cv], () => undefined, stop.signal), false);
    // whatever had gone there before would have come before this one
    assert.equal(await page.gives(id, [large], () => undefined), true);
    await until("the next one is there", () => form.said.length > length);
    assert.deepEqual(form.said.slice(length), [`cv large.pdf says ${text}`]);
  });
  await check("a dialog comes first for an agent, which gives nothing until then, and what a person picks goes on its way behind it", async () => {
    // the page asks something a moment after the press
    await page.navigate("about:blank").catch(() => undefined);
    await page.navigate(`${form.url}#asks`);
    const { id } = await asks(), { id: dialog } = await until("a dialog is open", () => page.dialog()), { length } = form.said;
    await assert.rejects(page.gives(id, [cv], () => undefined, new AbortController().signal), DialogOpen);
    assert.equal(page.file()?.id, id);
    const before = sent.length, given = page.gives(id, [cv], () => undefined);
    await until("it is on its way", () => sent.length > before);
    assert.equal(form.said.length, length);
    assert.equal(await page.answer(dialog, true), true);
    assert.equal(await given, true);
    await until("it has it once", () => form.said.length > length);
    assert.deepEqual(form.said.slice(length), ["cv 이력서.pdf says on the PC"]);
  });
  await check("no path of this PC was named there", async () => {
    assert.deepEqual(sent.filter((one) => one.includes(dir) || one.includes("setFileInputFiles")), []);
  });
  page.close();
  await gate.closes();
  socket.close();
} finally {
  chrome.kill();
  await new Promise((resolve) => { if (chrome.exitCode !== null || chrome.signalCode !== null) resolve(null); else chrome.once("exit", resolve); });
  await form.stop();
  rmSync(dir, { recursive: true, force: true });
}
if (failed > 0) process.exit(1);

import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, errors as playwrightErrors, type BrowserContext, type Locator, type Page } from "playwright-core";
import { createServer } from "../apps/host/index.ts";
import { workspaceClose } from "../apps/host/herdr/client.ts";

/**
 * Opens Settings from the keyboard with no pointer resting where it draws a row. A mouse left by an earlier click on a
 * spot Settings comes to cover would open that row's sentence (SettingsControls' useRowSentence), which takes the next
 * Escape for itself, as it should, and a check that Escape closes Settings would wait on it.
 */

async function openSettingsByKeys(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.keyboard.press("ControlOrMeta+Shift+Comma");
}

async function fileAction(scope: Locator | Page, name: string): Promise<Locator> {
  const link = scope.getByRole("link", { name, exact: true });
  if (await link.isVisible()) return link;
  // a pane's menu hangs from the page, not from the viewer
  const page = "page" in scope ? scope.page() : scope;
  const item = page.getByRole("menuitem", { name, exact: true });
  if (!(await item.isVisible())) await scope.getByRole("button", { name: "More", exact: true }).click();
  await item.waitFor();
  return item;
}
import { runMoreItem } from "./header-more.ts";
import { fileViewerReader } from "./file-viewer-reader-regression.ts";
import { ensureBuiltClient } from "./built-client.ts";
import { fileViewerPanel } from "./file-viewer-panel-regression.ts";
import { fileViewerTransitions } from "./file-viewer-transitions-regression.ts";
import { partUnits } from "./script-parts.ts";

/**
 * Two steps here timed out once each, in a merge queue run and under load (#5454), and did not repeat in ~50 runs:
 * a Close file click that never saw its button stable, and a tap whose chat link never showed. Such a step fails
 * with what the page held then, or says the page did not answer within 5 s: the button's
 * box, visibility and what covers it, the open dialogs, running animations and the chat scroller.
 */
const pageStateOn = (page: Page, step: string, name: string) => async (error: unknown): Promise<never> => {
  const snapshot = page.evaluate((wanted) => {
    const view = document.querySelector<HTMLElement>(".chat-view");
    const buttons = [...document.querySelectorAll("button")].filter((button) => (button.getAttribute("aria-label") ?? button.textContent ?? "").trim() === wanted);
    return {
      url: location.href, visibility: document.visibilityState, live: document.querySelector(".conn-live") !== null,
      chat: view && { className: view.className, top: view.scrollTop, height: view.scrollHeight, client: view.clientHeight, hasText: view.innerText.includes(wanted) },
      buttons: buttons.map((button) => {
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return { box: [box.x, box.y, box.width, box.height].map(Math.round), visible: button.checkVisibility(), disabled: button.disabled,
          covered: hit === null ? "nothing" : hit === button || button.contains(hit) ? null : `${hit.tagName}.${hit.className}` };
      }),
      dialogs: [...document.querySelectorAll("[role=dialog], .modal, .droplet")].map((node) => node.className).slice(0, 8),
      animations: document.getAnimations().map((animation) => (animation as CSSAnimation).animationName ?? (animation as CSSTransition).transitionProperty ?? "animation").slice(0, 10),
    };
  }, name).catch((reason: unknown) => `no snapshot: ${String(reason)}`);
  // a page that no longer answers still lets the original failure through
  const state = await Promise.race([snapshot, Bun.sleep(5_000).then(() => "the page did not answer within 5 s")]);
  throw new Error(`${step}: ${error instanceof Error ? error.message : String(error)}; page: ${JSON.stringify(state)}`, { cause: error });
};
process.env["OVIS_MACHINE_EVENTS_WS"] = "0";

const openFiles = async (page: import("playwright-core").Page) => {
  const headerButton = page.locator(".header-files-button");
  if (await headerButton.isVisible()) await headerButton.click();
  else await runMoreItem(page, "Browse files");
};

const transcriptLink = (page: Page, link: Locator): Locator =>
  page.locator(".pane-frame.is-current .chat-view").locator(link);
const reloadFollowingEnd = async (page: Page): Promise<void> => {
  // Scroll position is not under test; discard it after the app flushes it on pagehide.
  await page.evaluate(() => window.addEventListener("pagehide", () => sessionStorage.removeItem("ovis:chat-positions"), { once: true }));
  await page.reload();
};
// Dispatch waits for the link in the selected chat. It does not need the end of the chat to be
// presented, which is what data-pane-content acknowledges.
const activateInTranscript = (page: Page, link: Locator): Promise<void> =>
  transcriptLink(page, link).dispatchEvent("click");

// linkText is the link's name: the snapshot says which panes show it, so a timeout tells a link that
// never rendered from one in another pane or a chat that never presented
async function activateWithPaneDiagnostic(page: Page, link: Locator, linkText: string, expectedPane: string): Promise<void> {
  try {
    await activateInTranscript(page, link);
  } catch (error) {
    if (!(error instanceof playwrightErrors.TimeoutError)) throw error;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const snapshot = await Promise.race([
      page.evaluate(({ expectedPane, linkText }) => {
        const frame = document.querySelector(".pane-frame.is-current");
        const currentPane = frame?.getAttribute("data-layout-pane") ?? null;
        const chat = frame?.querySelector(".chat-view");
        const linkPanes = new Set<string | null>();
        for (const element of document.querySelectorAll("body *")) {
          if (element.textContent?.trim() === linkText) {
            linkPanes.add(element.closest(".pane-frame")?.getAttribute("data-layout-pane") ?? null);
          }
        }
        return {
          readyState: document.readyState,
          connection: document.querySelector(".conn-live") !== null ? "live" : document.querySelector("[class*='conn-']")?.className ?? null,
          currentPane,
          matchesExpectedPane: currentPane === expectedPane,
          hasChatView: chat !== undefined && chat !== null,
          paneContent: chat?.getAttribute("data-pane-content") ?? frame?.querySelector(".chat-frame")?.getAttribute("data-pane-content") ?? null,
          chatRows: chat?.querySelectorAll("[data-chat-row]").length ?? 0,
          conversationSource: chat?.getAttribute("data-conversation-source") ?? chat?.querySelector("[data-conversation-source]")?.getAttribute("data-conversation-source") ?? null,
          lastChatRow: [...chat?.querySelectorAll("[data-chat-row]") ?? []].at(-1)?.textContent?.slice(0, 120) ?? null,
          linkFound: linkPanes.size > 0,
          linkPanes: [...linkPanes],
        };
      }, { expectedPane, linkText }).catch((cause: unknown) => ({ snapshotError: cause instanceof Error ? cause.message : String(cause) })),
      // Page.evaluate has no timeout and may never return if the renderer is stuck.
      new Promise<{ snapshotError: string }>((resolve) => {
        timer = setTimeout(() => resolve({ snapshotError: "DOM snapshot timed out" }), 2_000);
      }),
    ]).finally(() => clearTimeout(timer));
    console.error(`Transcript link timeout: ${JSON.stringify({ linkText, expectedPane, url: page.url(), ...snapshot })}`);
    throw error;
  }
}

/**
 * Isolation from the app's service worker, which answers every /assets/ file a page loads: on a loaded runner a page it
 * controlled stayed on "Loading Ovis" because a module preload it was answering failed (net::ERR_ABORTED, cancelled by
 * a cause the trace does not show) and the module graph never ran. No check here is about the worker
 * (scripts/pwa-update-browser-qa.ts is), so these pages take the app's no-worker paths, as on a plain-http address
 * (next/bridge/lib/pwa.ts). Playwright's `serviceWorkers: "block"` is no substitute: its init script reads navigator.serviceWorker,
 * which throws in the viewer's sandboxed frames, a page error.
 */
async function withoutWorker(context: BrowserContext): Promise<BrowserContext> {
  await context.addInitScript(() => { delete (Navigator.prototype as { serviceWorker?: unknown }).serviceWorker; });
  return context;
}

await ensureBuiltClient("file-viewer-regression");
await import("./test-herdr.ts");
const temp = mkdtempSync(join(tmpdir(), "ovis-file-back-"));
const root = join(temp, "work");
const stateDir = join(temp, "state");
mkdirSync(root);
// when each request reached the report server (epoch ms), for a Back that times out on it to say whether it arrived
const reportArrivals: { at: number; what: string }[] = [];
const reportServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => (reportArrivals.push({ at: Date.now(), what: `${request.method} ${new URL(request.url).pathname} ${request.headers.get("sec-fetch-dest") ?? ""}` }), new Response(
  '<!doctype html><h1>Same-host report</h1><a href="#details">Report details</a><section id="details">Details</section>',
  { headers: { "content-type": "text/html; charset=utf-8" } },
)) });
const reportUrl = `http://127.0.0.1:${reportServer.port}/report`;
const codexHome = join(root, "codex-home");
const thread = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc11";
mkdirSync(join(codexHome, "sessions"), { recursive: true });
const transcript = join(codexHome, "sessions", `rollout-2026-09-28T00-00-00-${thread}.jsonl`);
const chatImages = [
  "![Chat relative](./preview.svg)",
  `![Chat absolute](${join(root, "preview.svg")})`,
  `![Chat URI](${new URL(`file://${join(root, "preview.svg")}`).href})`,
  "![Chat encoded](./chart%20%23%3F%20%25%20%ED%95%9C%EA%B8%80.svg)",
  "![Chat missing](./missing.png)",
  "![Chat text](./notes.txt)",
  "![Chat external](https://example.com/unrequested.png)",
  "Before ![Chat broken inline](./broken.png) after",
].join("\n\n");
const fidelitySources = ["const last = 7;\n\n", "first\n", "first\n\nlast", "\n"];
writeFileSync(transcript, [
  { type: "session_meta", payload: { id: thread, cwd: root } },
  { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Show me the demo video." }] } },
  { type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: `Open [demo video](./preview.webm) or [notes](./notes.txt) or [guide](./docs/guide.md) or [big](./big.txt) or [big code](./big.ts) or [mid code](./mid.ts) or [deep quotes](./deep.md) or [empty](./empty.txt) or [slow preview](./slow.md) or [long notes](./long.md) or [many lines](./lines.txt) or [long list](./list.md) or [contents page](./toc.html) or [file URI notes](${new URL(`file://${join(root, "notes.txt")}`).href}) or [folder](${new URL(`file://${root}`).href}) or [web report](${reportUrl}).\n\n${new URL(`file://${join(root, "notes.txt")}`).href}\n\n\`\`\`ts\nconst answer = 42;\n\nexport { answer };\n\`\`\`\n\n${chatImages}` }] } },
  // a block the highlighter is quadratic on (a line of dashes in YAML): seconds on the page
  { type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "References: [source column](./target.ts:60:8), [source range](./target.ts#L60-L65), [Markdown line](./docs/guide.md#L6), [past end](./notes.txt:999), [past preview](./big.txt:999999), [capped line](./lines.txt:5)." }] } },
  { type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: `Dashes:\n\n\`\`\`yaml\n${"-".repeat(90_000)}\n\`\`\`` }] } },
  // more lines than are drawn one element each (LINE_ELEMENT_LIMIT): 30 000 elements held the page
  { type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: `Lines:\n\n\`\`\`\n${"x\n".repeat(30_000)}\`\`\`` }] } },
  ...fidelitySources.map((source, index) => ({ type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: `\`\`\`${index === 0 ? "ts" : "text"}\n${source}\n\`\`\`` }] } })),
  { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Take the screenshots." }] } },
  { type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "shoot", arguments: JSON.stringify({ cmd: "python3 shoot.py --out shots/report.html" }) } },
  { type: "response_item", payload: { type: "function_call_output", call_id: "shoot", output: `${join(root, "shots", "t00000.png")} (1600, 1000) -> (1255, 960)\nsaved shots/report.html\ndisplay image 1: [image/png]` } },
  { type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: `Shots:\n\n\`\`\`\n${join(root, "shots", "t00000.png")} (1600, 1000) -> (1255, 960)\n\`\`\`` }] } },
  { type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "Kinds: [extensionless](./README), [unknown text](./notes.custom), [dotted folder](./folder.txt), [page media](./media/page-media.html)." }] } },
].map((row) => JSON.stringify(row)).join("\n"));
const db = new Database(join(codexHome, "state_5.sqlite"));
db.exec("CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, archived INTEGER, agent_role TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, first_user_message TEXT)");
db.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 1, 1, 'cli', ?)").run(thread, transcript, root, "Show me the demo video.");
const side = join(root, "side");
mkdirSync(side);
writeFileSync(join(side, "notes.txt"), "Side pane notes\n");
const sideThread = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc12";
const sideTranscript = join(codexHome, "sessions", `rollout-2026-09-28T00-00-01-${sideThread}.jsonl`);
writeFileSync(sideTranscript, [
  { type: "session_meta", payload: { id: sideThread, cwd: side } },
  { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Where are the side notes?" }] } },
  { type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "Open [side notes](./notes.txt)." }] } },
].map((row) => JSON.stringify(row)).join("\n"));
db.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 1, 1, 'cli', ?)").run(sideThread, sideTranscript, side, "Where are the side notes?");
db.close();
const standIn = join(root, "codex");
// it lives until its pane closes: a clock of its own (it slept 600 s) ran out under a loaded runner before the last
// checks, herdr then reported a shell, and those pages opened the terminal instead of the chat they wait on
writeFileSync(standIn, "#!/bin/sh\nwhile read -r line; do :; done\n");
chmodSync(standIn, 0o755);
copyFileSync(join(import.meta.dir, "fixtures", "file-preview.webm"), join(root, "preview.webm"));
writeFileSync(join(root, "notes.txt"), "File preview history regression\n");
writeFileSync(join(root, "README"), "Extensionless text\n");
writeFileSync(join(root, "notes.custom"), "Unknown extension text\n");
mkdirSync(join(root, "folder.txt"));
writeFileSync(join(root, "folder.txt", "inside.txt"), "Chosen inside the popup\n");
// a rendered page whose recording is too large to put into it (EMBED_FILE_BYTES in apps/host/services/files/file-page.ts),
// so it plays from the address its render gives out: 1 150 s of silence as 8 kHz 8-bit mono WAV, 9.2 MB
mkdirSync(join(root, "media"));
const takeRate = 8_000;
const take = Buffer.alloc(44 + takeRate * 1_150, 0x80);
take.write("RIFF", 0);
take.writeUInt32LE(take.length - 8, 4);
take.write("WAVEfmt ", 8);
take.writeUInt32LE(16, 16);
take.writeUInt16LE(1, 20);
take.writeUInt16LE(1, 22);
take.writeUInt32LE(takeRate, 24);
take.writeUInt32LE(takeRate, 28);
take.writeUInt16LE(1, 32);
take.writeUInt16LE(8, 34);
take.write("data", 36);
take.writeUInt32LE(take.length - 44, 40);
writeFileSync(join(root, "media", "take.wav"), take);
writeFileSync(join(root, "media", "page-media.html"), `<!doctype html><meta charset="utf-8"><title>Page media</title><audio id="take" src="take.wav" preload="metadata" muted controls></audio>`);
const targetSource = Array.from({ length: 80 }, (_, index) => `export const line${index + 1} = ${index + 1};`).join("\n") + "\n\n";
writeFileSync(join(root, "target.ts"), targetSource);
mkdirSync(join(root, "docs"));
writeFileSync(join(root, "docs", "guide.md"), "# Guide\n\nSee [notes](../notes.txt).\n\n```ts\nconst x = 1;\n```\n");
const TEXT_LOAD_LIMIT = 256 * 1024;
const SOURCE_LOAD_LIMIT = 8 * 1024 * 1024;
writeFileSync(join(root, "big.txt"), `a line of plain text, ${"0123456789".repeat(8)}\n`.repeat(Math.ceil((SOURCE_LOAD_LIMIT + 1024 * 1024) / 103)));
writeFileSync(join(root, "big.ts"), "export const value = 1;\n".repeat(Math.ceil((TEXT_LOAD_LIMIT + 1024) / 24)));
writeFileSync(join(root, "mid.ts"), Array.from({ length: 3_000 }, (_, index) => `export const value${index + 1} = ${index + 1};`).join("\n") + "\n");
// 20 KB of nested quotes: parsed one level per `>`, they overflowed the stack and blanked the app
writeFileSync(join(root, "deep.md"), `${">".repeat(20_000)} deepest\n`);
// a YAML block of dashes in a Markdown file: seconds for the highlighter in Chromium as in Bun (8 s at
// 64 KB), while the Markdown parser reads it in a millisecond. A line of "[a" is slow in Bun alone:
// Chromium highlights 256 KB of it in under half a second, within the worker's budget.
writeFileSync(join(root, "slow.md"), `Notes on a slow file.\n\n\`\`\`yaml\n${"-".repeat(90_000)}\n\`\`\`\n`);
const longNotes = "# Notes\n\nA paragraph of ordinary notes, with *emphasis* and a [link](./notes.txt).\n\n".repeat(4_000);
writeFileSync(join(root, "long.md"), longNotes);
const longPrefix = longNotes.slice(0, TEXT_LOAD_LIMIT);
const longPreviewHeadings = longPrefix.slice(0, longPrefix.lastIndexOf("\n") + 1).split("\n").filter((line) => line.startsWith("# ")).length;
writeFileSync(join(root, "lines.txt"), "\n".repeat(TEXT_LOAD_LIMIT));
// more list items than a Preview draws (PREVIEW_ELEMENT_LIMIT): 65 536 of them held the page 1.6 s
writeFileSync(join(root, "list.md"), "- a\n".repeat(TEXT_LOAD_LIMIT / 4));
// an empty file has no first byte: its range answers 416, which is not an error
writeFileSync(join(root, "empty.txt"), "");
mkdirSync(join(root, "shots"));
writeFileSync(join(root, "shots", "t00000.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64"));
// a page whose script runs, and reports what it may not reach: the network and this app's storage
writeFileSync(join(root, "shots", "report.html"), `<!doctype html><meta charset="utf-8"><title>Report</title><body><h1 id="ran">static</h1><p id="net">waiting</p><p id="store"></p><img id="shot" alt="shot" src="t00000.png"><p id="pic">no picture</p><script>
document.getElementById("shot").decode().then(() => { document.getElementById("pic").textContent = "picture drawn"; }, () => {});
document.getElementById("ran").textContent = "script ran";
try { localStorage.length; document.getElementById("store").textContent = "storage reachable"; } catch { document.getElementById("store").textContent = "no storage"; }
fetch("/api/health").then(() => { document.getElementById("net").textContent = "network reachable"; }, () => { document.getElementById("net").textContent = "network blocked"; });
</script></body>`);
// a page with a table of contents: an anchor the reader clicks inside the frame is a navigation of
// the frame's own, an entry in the session history above the preview's (#1203)
writeFileSync(join(root, "toc.html"), `<!doctype html><meta charset="utf-8"><title>Contents</title><body><nav><a id="toc" href="#details">Details</a></nav><p id="ran">static</p><p style="height:1200px">body</p><h2 id="details">Details</h2><script>document.getElementById("ran").textContent = "contents ran";</script></body>`);
const markdownPath = join(root, "preview #1 & 한글.MD");
const markdownSource = "<p align=\"center\">\n  <img src=\"./preview.svg\" alt=\"Logo\" width=\"64\">\n</p>\n\n<p align=\"center\"><a href=\"https://example.com/\">website</a> &middot; <strong>bold</strong></p>\n\n# Markdown preview\n\n한글 문서도 새 탭에서 읽을 수 있습니다.\n\n| Item | State |\n| --- | --- |\n| Preview | Ready |\n\n- [x] Rendered\n\nSee [the other notes](other.md).\n\n```ts\nconst answer = 42;\n```\n\n![Local image](./preview.svg)\n\n```mermaid\ngraph LR\n  A[Read] --> B[Preview]\n```\n";
writeFileSync(markdownPath, markdownSource);
writeFileSync(join(root, "other.md"), "# Other notes\n\nLinked from the preview.\n");
writeFileSync(join(root, "chart #? % 한글.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="80"><rect width="240" height="80" fill="teal"/></svg>');
writeFileSync(join(root, "preview.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="80"><rect width="240" height="80" fill="teal"/></svg>');
writeFileSync(join(root, "broken.png"), "not PNG bytes");
let workspace: string | undefined;
let otherWorkspace: string | undefined;
let sideWorkspace: string | undefined;
let server: ReturnType<typeof createServer> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

/**
 * A history state without the marks of a dialog's own entry (lib/sheetHistory.ts). This page is
 * worked by touch, where a dialog holds an entry while it is up: the entry it opened over reads
 * the same as the dialog's own once these are left out.
 */
const unmarked = (state: unknown): unknown => {
  if (state === null || typeof state !== "object") return state;
  const { "ovis:sheet": _sheet, "ovis:sheet-under": _under, ...rest } = state as Record<string, unknown>;
  return rest;
};

/**
 * The units a run that is one part of several takes (scripts/script-parts.ts), asked for here as each spans the files
 * below. The main page's first visit is one: it ends on a Back to where it began. Its second visit is another, with
 * what reads what it leaves: the chat checks after it on that page (Wrap long lines on), and the image and report
 * pages, which read the settings it seeds in their browser context.
 */
const part = partUnits();
const units = { firstVisit: part.next(), secondVisit: part.next(), markdownTabs: part.next(), standalone: part.next(), transitions: part.next() };

/** What the parts in files of their own read of this file's setup: the workspaces, server and browser as they are when read (a part sets them). */
const shared = { root, stateDir, standIn, thread, transcript, side, sideThread, sideTranscript, codexHome, withoutWorker,
  fidelitySources, openSettingsByKeys, reloadFollowingEnd, activateWithPaneDiagnostic, activateInTranscript,
  openFiles, pageStateOn, unmarked, targetSource, fileAction, markdownPath, markdownSource,
  longPreviewHeadings, reportUrl, reportArrivals, units,
  get workspace() { return workspace; },
  set workspace(value: typeof workspace) { workspace = value; },
  get sideWorkspace() { return sideWorkspace; },
  set sideWorkspace(value: typeof sideWorkspace) { sideWorkspace = value; },
  get server() { return server; },
  set server(value: typeof server) { server = value; },
  get browser() { return browser; },
  set browser(value: typeof browser) { browser = value; },
  get otherWorkspace() { return otherWorkspace; },
  set otherWorkspace(value: typeof otherWorkspace) { otherWorkspace = value; },
};
export type FileViewerShared = typeof shared;

try {
  const a = await fileViewerReader(shared);
  const b = await fileViewerPanel(shared, a);
  await fileViewerTransitions(shared, a, b);
} finally {
  await browser?.close();
  await reportServer.stop(true);
  await server?.stop();
  // each one closes even when another's close fails: a stand-in ends only when its pane closes
  const closed = await Promise.allSettled([otherWorkspace, sideWorkspace, workspace].flatMap((id) => id ? [workspaceClose(id)] : []));
  rmSync(temp, { recursive: true, force: true });
  const failed = closed.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
  // not thrown: a throw here would replace the failure that brought the run to this cleanup
  if (failed.length > 0) {
    console.error(new AggregateError(failed, "workspace cleanup failed"));
    process.exitCode = 1;
  }
}


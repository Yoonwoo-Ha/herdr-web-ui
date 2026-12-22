/**
 * Settings > Chat > Open files > In a split: a file or a repository diff opens as a panel of the pane's own tab,
 * beside the pane (apps/web/src/lib/docPanels.ts). Every file opened from the pane or from Files, and every change,
 * takes a tab of its own; the list the folder button opens there is scripts/doc-panel-files-regression.ts's. The panel comes back after a reload and stays through a
 * dropped connection, closing it leaves the pane's terminal and its agent running, a file that is gone or refused
 * says so, a note being written on a change outlives its pane, and a record this release does not read is neither drawn nor written over. A picture, and a folder named
 * like a text file, stay popups whichever way they are asked for, and a panel too narrow for its tabs and its file's
 * actions still reaches each of them.
 * Run under `bun run check run --build bun scripts/doc-panel-regression.ts`.
 */
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page, WebSocketRoute } from "playwright-core";
import { herdrRpc, paneSplit } from "../apps/host/herdr/client.ts";
import { waitUntil } from "./browser-page.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";

process.env["OVIS_MACHINE_EVENTS_WS"] = "0";

const THREAD = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc41";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

async function git(cwd: string, ...args: string[]): Promise<void> {
  const run = Bun.spawn(["git", "-c", "user.name=ovis-test", "-c", "user.email=ovis-test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  assert.equal(await run.exited, 0, `git ${args.join(" ")}: ${await new Response(run.stderr).text()}`);
}

const chatLink = (page: Page, name: string): Locator => page.locator(".pane-frame.is-current .chat-view").getByRole("button", { name, exact: true });
const panel = (page: Page): Locator => page.locator(".doc-panel");
const tabs = (page: Page): Promise<string[]> => panel(page).getByRole("tab").allTextContents();
const frontTab = (page: Page): Promise<string | null> => panel(page).locator('[role="tab"][aria-selected="true"]').textContent();
const popup = (page: Page): Locator => page.locator(".modal.file-viewer");
const stored = (page: Page, key: string): Promise<string | null> => page.evaluate((name) => localStorage.getItem(name), key);
const back = (page: Page): Promise<void> => page.evaluate(() => { window.dispatchEvent(new Event("focus")); });

/** Files itself, on its Changes: with this setting the folder button opens the pane's own list. */
async function openFiles(page: Page): Promise<Locator> {
  await page.locator(".header-changes-button").click();
  const files = page.getByRole("dialog", { name: "Files", exact: true });
  await files.waitFor();
  return files;
}

async function reloaded(page: Page): Promise<void> {
  await page.reload();
  await page.locator(".conn-live").waitFor();
}

await withLiveBrowser({
  tempPrefix: "ovis-doc-panel-",
  server: (root) => ({ codexHome: join(root, "codex-home"), sshCandidates: { sshDir: join(root, "no-ssh"), readStatus: async () => null } }),
}, async (live) => {
  const { root, origin } = live;
  const work = join(root, "work");
  const codexHome = join(root, "codex-home");
  mkdirSync(join(work, "docs"), { recursive: true });
  mkdirSync(join(work, "src"), { recursive: true });
  mkdirSync(join(codexHome, "sessions"), { recursive: true });
  mkdirSync(join(work, "archive.md"));
  writeFileSync(join(work, "archive.md", "inside.txt"), "Kept from the last release.\n");
  writeFileSync(join(work, "docs", "guide.md"), "# Release guide\n\nRead the [other notes](./other.md) too. The [diagram](../shot.png) shows the steps.\n");
  writeFileSync(join(work, "docs", "other.md"), "# Other notes\n\nLinked from the guide.\n");
  writeFileSync(join(work, "docs", "moved.md"), "# Moving target\n\nThis file is renamed while its tab is open.\n");
  writeFileSync(join(work, "docs", "locked.md"), "# Locked\n\nThis file loses its read permission.\n");
  writeFileSync(join(work, "notes.txt"), "Plain notes for the release.\n");
  writeFileSync(join(work, "shot.png"), Buffer.from(PNG, "base64"));
  const source = Array.from({ length: 12 }, (_, index) => `export const step${index + 1} = ${index + 1};`).join("\n") + "\n";
  writeFileSync(join(work, "src", "app.ts"), source);
  writeFileSync(join(work, ".gitignore"), "codex\n");
  await git(root, "init", "-q", "-b", "main", work);
  await git(work, "add", "-A");
  await git(work, "commit", "-q", "-m", "first");
  writeFileSync(join(work, "src", "app.ts"), source.replace("step3 = 3;", "step3 = 30;"));

  const transcript = join(codexHome, "sessions", `rollout-2026-12-16T00-00-00-${THREAD}.jsonl`);
  writeFileSync(transcript, [
    { type: "session_meta", payload: { id: THREAD, cwd: work } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "What should I read?" }] } },
    { type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "Read the [guide](./docs/guide.md), the [notes](./notes.txt), the [moving page](./docs/moved.md), the [locked page](./docs/locked.md), the [archive](./archive.md) and the [picture](./shot.png)." }] } },
  ].map((row) => JSON.stringify(row)).join("\n"));
  const db = new Database(join(codexHome, "state_5.sqlite"));
  db.exec("CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, archived INTEGER, agent_role TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, first_user_message TEXT)");
  db.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 1, 1, 'cli', ?)").run(THREAD, transcript, work, "What should I read?");
  db.close();
  // it lives until its pane closes: what "the agent still runs" is read from
  const standIn = join(work, "codex");
  writeFileSync(standIn, "#!/bin/sh\nwhile read -r line; do :; done\n");
  chmodSync(standIn, 0o755);

  const created = await live.createWorkspace({ cwd: work, label: "ovis-test-doc-panel" });
  const pane = created.root_pane.pane_id;
  const agentPids = async (): Promise<number[]> => {
    const info = await herdrRpc<{ process_info?: { foreground_processes?: { pid: number; argv?: string[] }[] } }>("pane.process_info", { pane_id: pane });
    return (info.process_info?.foreground_processes ?? []).filter((process) => process.argv?.includes(standIn)).map((process) => process.pid);
  };
  await herdrRpc("pane.send_text", { pane_id: pane, text: `${standIn} resume ${THREAD}\n` });
  await waitUntil(async () => (await agentPids()).length > 0, "the stand-in agent runs in the pane");
  await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "codex", state: "idle", agent_session_path: transcript });
  const url = `${origin}/?pane=${encodeURIComponent(pane)}`;
  const key = `ovis:pane-docs:${pane}`;
  const split = { language: "en", defaultView: "chat", fileOpen: "split" };

  let socket: WebSocketRoute | null = null;
  let admit = true;
  const routed = (page: Page): Promise<void> => page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
    if (!admit) { void route.close(); return; }
    route.connectToServer();
    socket = route;
  });
  await live.openPage({ width: 1440, height: 900, settings: split, url, waitForLive: true, timeoutMs: 15_000, checkErrors: "the split page", beforeGoto: routed }, async ({ page }) => {
    const closes: string[] = [];
    page.on("request", (request) => { if (request.method() !== "GET" && /\/api\/(?:(?:pane|tab|workspace)\/(?:close|split|zoom|move|swap|resize)|layout\/)/.test(new URL(request.url()).pathname)) closes.push(`${request.method()} ${new URL(request.url()).pathname}`); });
    await chatLink(page, "guide").waitFor();
    const frame = page.locator(`.pane-frame[data-layout-pane="${pane}"]`);
    const whole = (await frame.boundingBox())!;

    await chatLink(page, "guide").click();
    await panel(page).getByRole("heading", { name: "Release guide", exact: true }).waitFor();
    const beside = { pane: (await frame.boundingBox())!, panel: (await panel(page).boundingBox())! };
    assert.ok(beside.panel.x >= beside.pane.x + beside.pane.width - 1, `the panel stands right of its pane: ${JSON.stringify(beside)}`);
    assert.ok(Math.abs(beside.panel.y - beside.pane.y) <= 1 && Math.abs(beside.panel.height - beside.pane.height) <= 1, `the panel is as tall as its pane: ${JSON.stringify(beside)}`);
    assert.ok(beside.panel.x + beside.panel.width <= whole.x + whole.width + 1, `the two share the cell the pane had alone: ${JSON.stringify({ whole, beside })}`);
    assert.equal(await popup(page).count() + await page.locator("aside.file-panel").count(), 0, "no viewer opens over the app or beside the pane column");
    assert.equal(await page.evaluate(() => history.state?.["ovis:file-preview"]), undefined, "the panel takes no history entry");
    assert.deepEqual(await tabs(page), ["guide.md"]);
    await live.shot(page, "doc-panel-beside-chat.png");
    console.log("PASS a file opened from the pane splits the pane's tab and stands right of it, with no popup, side panel or history entry");

    await chatLink(page, "notes").click();
    await panel(page).getByText("Plain notes for the release.", { exact: true }).waitFor();
    assert.deepEqual(await tabs(page), ["guide.md", "notes.txt"], "the next file from the pane joins it as a tab");
    await panel(page).getByRole("button", { name: "Close notes.txt", exact: true }).click();
    await panel(page).getByRole("heading", { name: "Release guide", exact: true }).waitFor();
    await panel(page).getByRole("button", { name: "other notes", exact: true }).click();
    await panel(page).getByRole("heading", { name: "Other notes", exact: true }).waitFor();
    assert.deepEqual(await tabs(page), ["guide.md", "other.md"], "so does a link inside the document");
    await chatLink(page, "guide").click();
    await panel(page).getByRole("heading", { name: "Release guide", exact: true }).waitFor();
    assert.deepEqual(await tabs(page), ["guide.md", "other.md"], "a file that has a tab comes to the front in it");
    console.log("PASS the next file from the pane, and a link inside a document, each join as a tab, and an open one comes to the front");

    let files = await openFiles(page);
    await files.getByRole("button", { name: "Browse", exact: true }).click();
    await files.getByRole("button", { name: "notes.txt", exact: false }).click();
    await files.waitFor({ state: "detached" });
    await panel(page).getByText("Plain notes for the release.", { exact: true }).waitFor();
    assert.deepEqual(await tabs(page), ["guide.md", "other.md", "notes.txt"], "a file opened from Files takes a tab of its own");
    files = await openFiles(page);
    await files.locator(".repo-change").filter({ hasText: "app.ts" }).click();
    await files.waitFor({ state: "detached" });
    await panel(page).locator(".repo-diff-pane").getByText("step3 = 30", { exact: false }).first().waitFor();
    assert.deepEqual(await tabs(page), ["guide.md", "other.md", "notes.txt", "app.ts"], "a change takes a tab of its own");
    assert.equal(await page.locator(".modal.repo-diff-viewer").count(), 0, "the diff is drawn in the panel, not in a dialog");
    await live.shot(page, "doc-panel-diff-tab.png");
    console.log("PASS a file opened from Files and a change each take a tab of their own in the same panel");

    await chatLink(page, "picture").click();
    await popup(page).locator("img").waitFor();
    assert.deepEqual(await tabs(page), ["guide.md", "other.md", "notes.txt", "app.ts"], "a picture is not put in the split");
    await popup(page).getByRole("button", { name: "Close file", exact: true }).click();
    await popup(page).waitFor({ state: "detached" });
    console.log("PASS a picture still opens as a popup");

    const kept = await stored(page, key);
    assert.ok(kept !== null, "the panel is kept under its pane's ID");
    await reloaded(page);
    await panel(page).locator(".repo-diff-pane").getByText("step3 = 30", { exact: false }).first().waitFor();
    assert.deepEqual(await tabs(page), ["guide.md", "other.md", "notes.txt", "app.ts"]);
    assert.equal(await frontTab(page), "app.ts", "the tab that was in front is in front again");
    assert.equal(await stored(page, key), kept, "a reload changes nothing in the record");
    console.log("PASS the panel, its tabs and the tab in front come back after a reload");

    admit = false;
    await socket!.close();
    await page.waitForFunction(() => document.querySelector(".conn-live") === null);
    assert.deepEqual(await tabs(page), ["guide.md", "other.md", "notes.txt", "app.ts"], "the panel stays while the connection is down");
    admit = true;
    await page.locator(".conn-live").waitFor();
    await panel(page).locator(".repo-diff-pane").getByText("step3 = 30", { exact: false }).first().waitFor();
    assert.deepEqual(await tabs(page), ["guide.md", "other.md", "notes.txt", "app.ts"]);
    assert.equal(await frontTab(page), "app.ts");
    assert.equal(await stored(page, key), kept, "a reconnect changes nothing in the record");
    console.log("PASS the panel stays through a dropped connection and is the same once the connection is back");

    const handle = page.locator(".doc-panel-divider");
    const before = (await frame.boundingBox())!;
    const grip = (await handle.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2 - 160, grip.y + grip.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(({ id, was }) => (document.querySelector(`.pane-frame[data-layout-pane="${id}"]`)?.getBoundingClientRect().width ?? was) < was - 120, { id: pane, was: before.width });
    const narrowed = (await frame.boundingBox())!.width;
    await reloaded(page);
    await panel(page).waitFor();
    assert.ok(Math.abs((await frame.boundingBox())!.width - narrowed) <= 2, "the share the divider left is kept across a reload");
    console.log("PASS dragging the divider between the pane and its panel moves both, and the share is kept");

    await page.setViewportSize({ width: 900, height: 900 });
    await panel(page).waitFor({ state: "detached" });
    assert.ok((await frame.boundingBox())!.width > narrowed + 100, "the pane takes its whole cell where a panel has no room");
    await chatLink(page, "notes").click();
    await popup(page).getByText("Plain notes for the release.", { exact: true }).waitFor();
    await popup(page).getByRole("button", { name: "Close file", exact: true }).click();
    await popup(page).waitFor({ state: "detached" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await panel(page).waitFor();
    assert.deepEqual(await tabs(page), ["guide.md", "other.md", "notes.txt", "app.ts"], "the panel is back as it was once the window is wide again");
    console.log("PASS a window too narrow for a panel draws none and opens a popup; widened, the panel is back");

    const running = await agentPids();
    await page.locator(".view-switch .lens-option.is-terminal").click();
    await page.locator('.view-switch .lens-option.is-terminal[aria-pressed="true"]').waitFor();
    await live.shot(page, "doc-panel-beside-terminal.png");
    closes.length = 0;
    await panel(page).getByRole("button", { name: "Close documents", exact: true }).click();
    await panel(page).waitFor({ state: "detached" });
    await page.waitForFunction(({ id, was }) => (document.querySelector(`.pane-frame[data-layout-pane="${id}"]`)?.getBoundingClientRect().width ?? 0) >= was - 1, { id: pane, was: whole.width });
    assert.deepEqual(closes, [], "closing the panel asks the PC to close no pane, tab or workspace and to change no layout");
    assert.deepEqual(await agentPids(), running, "the agent's own process still runs in the pane");
    assert.equal(await stored(page, key), null, "nothing of the panel is kept");
    await reloaded(page);
    await frame.waitFor();
    assert.equal(await panel(page).count(), 0, "a closed panel stays closed");
    assert.deepEqual(await agentPids(), running);
    await page.locator(".view-switch .lens-option.is-chat").click();
    await chatLink(page, "guide").waitFor();
    console.log("PASS closing the panel sends the PC no close or layout request and stays closed after a reload, and the agent's process keeps running");

    await chatLink(page, "moving page").click();
    await panel(page).getByRole("heading", { name: "Moving target", exact: true }).waitFor();
    await waitUntil(async () => (await stored(page, key))?.includes(JSON.stringify(join(work, "docs", "moved.md"))) === true, "the tab keeps the file's full path");
    renameSync(join(work, "docs", "moved.md"), join(work, "docs", "moved-away.md"));
    await back(page);
    const gone = panel(page).locator('[role="tabpanel"]:not([hidden]) .file-viewer-gone');
    await gone.waitFor();
    assert.equal(await gone.getAttribute("data-failure"), "missing");
    assert.equal(await gone.getAttribute("role"), "alert");
    assert.equal(await gone.locator(".file-viewer-gone-path").textContent(), join(work, "docs", "moved.md"), "the state names the path the file was looked for at");
    await live.shot(page, "doc-panel-file-gone.png");
    await reloaded(page);
    await gone.waitFor();
    assert.equal(await gone.getAttribute("data-failure"), "missing", "the state is the same after a reload");
    renameSync(join(work, "docs", "moved-away.md"), join(work, "docs", "moved.md"));
    await gone.getByRole("button", { name: "Try again", exact: true }).click();
    await panel(page).getByRole("heading", { name: "Moving target", exact: true }).waitFor();
    assert.equal(await gone.count(), 0);
    console.log("PASS a file moved away while its tab is open says so when the window comes back and after a reload, and reads again once it is back");

    rmSync(join(work, "docs", "moved.md"));
    await panel(page).getByRole("button", { name: "Reload file", exact: true }).click();
    await gone.waitFor();
    assert.equal(await gone.getAttribute("data-failure"), "missing");
    console.log("PASS a deleted file says so on Reload");

    if (process.getuid?.() === 0) console.log("SKIP a file that lost its read permission: this run is root, which reads it all the same");
    else {
      await chatLink(page, "locked page").click();
      await panel(page).getByRole("heading", { name: "Locked", exact: true }).waitFor();
      chmodSync(join(work, "docs", "locked.md"), 0o000);
      await back(page);
      await gone.waitFor();
      assert.equal(await gone.getAttribute("data-failure"), "forbidden", "a file the PC may no longer read is told apart from one that is gone");
      await live.shot(page, "doc-panel-file-refused.png");
      chmodSync(join(work, "docs", "locked.md"), 0o644);
      await back(page);
      await panel(page).getByRole("heading", { name: "Locked", exact: true }).waitFor();
      console.log("PASS a file that lost its read permission says it was refused, and reads again once it is readable");
    }

    for (const [what, record] of [["text that is no record", "{"], ["a record from before versions", JSON.stringify({ tabs: [{ id: "a", path: "notes.txt" }] })]] as const) {
      await page.evaluate(({ name, value }) => localStorage.setItem(name, value), { name: key, value: record });
      await reloaded(page);
      await chatLink(page, "guide").waitFor();
      assert.equal(await panel(page).count(), 0, `${what} draws no panel`);
    }
    await chatLink(page, "guide").click();
    await panel(page).getByRole("heading", { name: "Release guide", exact: true }).waitFor();
    assert.equal(JSON.parse((await stored(page, key))!).v, 1, "the next document opened writes a record of this release over it");
    console.log("PASS a damaged record and one from before versions load as no panel, and the next document opened replaces them");

    // a version no release reads yet: the second is what a panel that holds a page is written as (apps/web/src/lib/docPanels.ts)
    const newer = JSON.stringify({ v: 99, layout: { rows: [{ kind: "browser", url: "http://localhost:3000/" }] } });
    await page.evaluate(({ name, value }) => localStorage.setItem(name, value), { name: key, value: newer });
    await reloaded(page);
    await chatLink(page, "guide").waitFor();
    assert.equal(await panel(page).count(), 0, "a record a newer Ovis wrote is not drawn");
    await chatLink(page, "guide").click();
    await popup(page).getByRole("heading", { name: "Release guide", exact: true }).waitFor();
    assert.equal(await stored(page, key), newer, "and it is not written over: the file opens as a popup instead");
    await popup(page).getByRole("button", { name: "Close file", exact: true }).click();
    await popup(page).waitFor({ state: "detached" });
    await page.evaluate((name) => localStorage.removeItem(name), key);
    console.log("PASS a record a newer Ovis wrote is neither drawn nor written over");

    await reloaded(page);
    await chatLink(page, "guide").click();
    await panel(page).getByRole("button", { name: "diagram", exact: true }).click();
    await popup(page).locator("img").waitFor();
    assert.deepEqual(await tabs(page), ["guide.md"], "a picture linked from a document in the panel is not put in the split");
    await popup(page).getByRole("button", { name: "Close file", exact: true }).click();
    await popup(page).waitFor({ state: "detached" });
    await chatLink(page, "archive").click();
    await popup(page).getByRole("button", { name: "inside.txt", exact: false }).waitFor();
    assert.deepEqual(await tabs(page), ["guide.md"], "a folder named like a text file is shown as a popup, and its tab is gone");
    await popup(page).getByRole("button", { name: "Close file", exact: true }).click();
    await popup(page).waitFor({ state: "detached" });
    console.log("PASS a picture linked from a document in the panel, and a folder named like a text file, open as popups");

    const crowd = [...Array.from({ length: 7 }, (_, at) => ({ id: `t${at + 1}`, kind: "file", path: join(work, "docs", `a-rather-long-name-${at + 1}.md`) })), { id: "t8", kind: "file", path: join(work, "docs", "guide.md") }];
    await page.evaluate(({ name, value }) => localStorage.setItem(name, value), { name: key, value: JSON.stringify({ v: 1, ratio: 0.8, active: "t8", tabs: crowd }) });
    await reloaded(page);
    await panel(page).getByRole("heading", { name: "Release guide", exact: true }).waitFor();
    const row = panel(page).getByRole("tablist");
    const fit = await row.evaluate((list) => {
      const front = list.querySelector(".doc-panel-item.is-active")!.getBoundingClientRect();
      const box = list.getBoundingClientRect();
      return { overflows: list.scrollWidth > list.clientWidth, frontShown: front.left >= box.left - 1 && front.right <= box.right + 1, at: list.scrollLeft, width: box.width };
    });
    assert.ok(fit.overflows && fit.frontShown && fit.at > 0, `the tabs do not fit, and the one in front is scrolled into view: ${JSON.stringify(fit)}`);
    assert.equal(await panel(page).locator('.file-viewer-wide[aria-label="Download"]').isVisible(), false, "the toolbar's own Download has no room");
    await panel(page).getByRole("button", { name: "More", exact: true }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "Download", exact: true }).click();
    assert.equal((await download).suggestedFilename(), "guide.md", "and More still downloads the file");
    await row.hover();
    await page.mouse.wheel(0, -600);
    await page.waitForFunction(({ id, was }) => (document.querySelector(`[data-doc-panel="${id}"] [role="tablist"]`)?.scrollLeft ?? was) < was, { id: pane, was: fit.at });
    await panel(page).getByRole("tab").first().click();
    assert.equal(await frontTab(page), "a-rather-long-name-1.md");
    await panel(page).getByRole("button", { name: "Close documents", exact: true }).click();
    await panel(page).waitFor({ state: "detached" });
    console.log("PASS a panel too narrow for its tabs scrolls them with the wheel and keeps the one in front in view, and More holds the file's actions");
  });

  await live.openPage({ phone: true, settings: split, url, waitForLive: true, timeoutMs: 15_000, checkErrors: "the phone page" }, async ({ page }) => {
    await chatLink(page, "guide").click();
    await popup(page).getByRole("heading", { name: "Release guide", exact: true }).waitFor();
    assert.equal(await panel(page).count(), 0);
    assert.equal(await stored(page, key), null);
    console.log("PASS on a phone the same setting opens the file as a popup, as before");
  });

  const second = (await paneSplit(pane, "right", false)).pane_id;
  await live.openPage({ width: 1920, height: 900, settings: split, url, waitForLive: true, timeoutMs: 15_000, checkErrors: "the closing pane" }, async ({ page }) => {
    const beside = (id: string): Locator => page.locator(`.doc-panel[data-doc-panel="${id}"]`);
    await chatLink(page, "guide").waitFor();
    await (await openFiles(page)).locator(".repo-change").filter({ hasText: "app.ts" }).click();
    await beside(pane).locator(".repo-diff-pane").getByText("step3 = 30", { exact: false }).first().click();
    await beside(pane).getByRole("button", { name: "Add a note", exact: true }).click();
    await beside(pane).getByRole("textbox", { name: "Note", exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.matches(".repo-diff-line-note-field"));
    await page.keyboard.type("why thirty?");
    await herdrRpc("pane.close", { pane_id: pane });
    const note = beside(second).getByRole("textbox", { name: "Note", exact: true });
    await note.waitFor();
    assert.equal(await note.inputValue(), "why thirty?");
    assert.ok(await beside(second).getByRole("button", { name: "Add to next message", exact: true }).isDisabled(), "it was not written for this pane");
    assert.equal(await page.evaluate(() => document.activeElement?.matches(".repo-diff-line-note-field")), false, "the note takes no focus where nobody pressed for it");
    await (await openFiles(page)).locator(".repo-change").filter({ hasText: "app.ts" }).click();
    await page.waitForFunction((id) => document.querySelectorAll(`.doc-panel[data-doc-panel="${id}"] [role="tab"]`).length === 2, second);
    await beside(second).locator('[role="tabpanel"]:not([hidden]) .repo-diff-pane').getByText("step3 = 30", { exact: false }).first().waitFor();
    assert.equal(await note.count(), 0, "the same change opened beside the other pane has no note");
    await beside(second).getByRole("tab").first().click();
    assert.equal(await note.inputValue(), "why thirty?");
    console.log("PASS a note being written on a change stays with it beside another pane when its own closes, and goes to no other agent");
  });
});

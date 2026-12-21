/**
 * The file viewer's reader part of scripts/file-viewer-regression.ts, run from it first: opening files from a transcript,
 * the code and markdown readers and their fidelity, and the sizes past which a file loads in parts.
 */
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "../apps/host/index.ts";
import { workspaceCreate, herdrRpc } from "../apps/host/herdr/client.ts";
import { openSettingsPage } from "./settings-page.ts";
import { drawsNoDroplet } from "./draws-no-droplet.ts";
import { sheetEntryLeft, sheetsSettled } from "./sheets-settled.ts";
import { chromePath } from "./chrome-path.ts";
import { recordHistory, tracedWait } from "./history-trace.ts";
import type { FileViewerShared } from "./file-viewer-regression.ts";
import { runClientDir } from "./built-client.ts";

export async function fileViewerReader(m: FileViewerShared) {
  const { root, stateDir, standIn, thread, transcript, side, sideThread, sideTranscript, codexHome, withoutWorker,
    fidelitySources, openSettingsByKeys, reloadFollowingEnd, activateWithPaneDiagnostic, activateInTranscript,
    openFiles } = m;
  const init = Bun.spawn(["git", "init", "-q", "-b", "main", root], { stdout: "pipe", stderr: "pipe" });
  assert.equal(await init.exited, 0, await new Response(init.stderr).text());
  writeFileSync(join(root, ".gitignore"), "*\n!notes.txt\n!preview.webm\n");
  const created = await workspaceCreate({ cwd: root, label: "ovis-test-file-back" });
  m.workspace = created.workspace.workspace_id;
  const pane = created.root_pane.pane_id;
  await herdrRpc("pane.send_text", { pane_id: pane, text: `${standIn} resume ${thread}\n` });
  for (let attempt = 0; attempt < 100; attempt++) {
    const info = await herdrRpc<{ process_info?: { foreground_processes?: { argv?: string[] }[] } }>("pane.process_info", { pane_id: pane });
    if (info.process_info?.foreground_processes?.some((process) => process.argv?.includes(standIn))) break;
    if (attempt === 99) throw new Error("test Codex process did not start");
    await Bun.sleep(50);
  }
  await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "codex", state: "idle", agent_session_path: transcript });
  // Both Codex fixtures must be in the initial snapshot. Selecting a row first seen as a
  // shell can otherwise settle its lens to Terminal before the agent report reaches the page.
  const sideCreated = await workspaceCreate({ cwd: side, label: "ovis-test-file-back-side" });
  m.sideWorkspace = sideCreated.workspace.workspace_id;
  const sidePane = sideCreated.root_pane.pane_id;
  await herdrRpc("pane.send_text", { pane_id: sidePane, text: `${standIn} resume ${sideThread}\n` });
  for (let attempt = 0; attempt < 100; attempt++) {
    const info = await herdrRpc<{ process_info?: { foreground_processes?: { argv?: string[] }[] } }>("pane.process_info", { pane_id: sidePane });
    if (info.process_info?.foreground_processes?.some((process) => process.argv?.includes(standIn))) break;
    if (attempt === 99) throw new Error("side test Codex process did not start");
    await Bun.sleep(50);
  }
  await herdrRpc("pane.report_agent", { pane_id: sidePane, source: "manual", agent: "codex", state: "idle", agent_session_path: sideTranscript });
  m.server = createServer({ distDir: runClientDir(), port: 0, hostname: "127.0.0.1", token: "", stateDir, codexHome, sshCandidates: { sshDir: join(root, "no-ssh"), readStatus: async () => null } });
  const origin = `http://127.0.0.1:${m.server.port}`;
  m.browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
  // the launched browser itself, which this part and the later ones read: `m.browser` stays possibly undefined for the cleanup
  const browser = m.browser;
  const context = await withoutWorker(await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }));
  await drawsNoDroplet(context);
  const page = await context.newPage();
  await page.addInitScript(() => {
    // the app's own document only: a sandboxed HTML page the viewer frames has no storage to seed
    if (window.top !== window) return;
    if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", chatFontSize: 17, chatFontFamily: "Georgia", fileOpen: "panel", webLinks: "panel" }));
    const record = window as unknown as { longTasks: { startTime: number; duration: number }[] };
    record.longTasks = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) record.longTasks.push({ startTime: entry.startTime, duration: entry.duration });
    }).observe({ type: "longtask" });
  });
  await page.addInitScript(recordHistory);
  const viewerWait = tracedWait(page);
  // a freeze these guard lasts many seconds (the slow Markdown file highlighted on the page's own
  // thread held it past a 10s click); a loaded CI runner stretches the app's ordinary work to just
  // over 1s (1065ms seen on CI), which is no freeze
  const frozen = async (since = 0) => (await page.evaluate(() => (window as unknown as { longTasks?: { startTime: number; duration: number }[] }).longTasks ?? []))
    .filter(({ startTime, duration }) => startTime >= since && duration >= 2_000).map(({ duration }) => duration);
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const videoLink = page.getByRole("button", { name: "demo video", exact: true });
  const preview = page.getByRole("dialog", { name: "preview.webm", exact: true }).or(page.getByRole("complementary", { name: "preview.webm", exact: true }));
  const notesLink = page.getByRole("button", { name: "notes", exact: true });
  const panel = page.locator("aside.file-panel");
  const contentsLink = page.getByRole("button", { name: "contents page", exact: true });
  const filesDialog = page.getByRole("dialog", { name: "Files", exact: true });
  const reader = { browser, preview, filesDialog, panel, page, notesLink, videoLink, pane, sidePane, origin, errors, viewerWait,
    frozen, context, contentsLink };
  if (!m.units.firstVisit) return reader;
  await page.goto(`${origin}/api/health`);
  await page.goto(`${origin}/?pane=${encodeURIComponent(pane)}`);
  await page.locator(".conn-live").waitFor();
  assert.equal(await page.evaluate(() => {
    const probe = document.body.appendChild(Object.assign(document.createElement("div"), { className: "droplet" }));
    const visibility = getComputedStyle(probe).visibility;
    probe.remove();
    return visibility;
  }), "hidden", "this script's pages draw no alert droplet");
  await videoLink.waitFor();
  await page.locator(".markdown-code").first().locator(".hl-keyword", { hasText: "const" }).waitFor();
  await page.locator(".markdown-code .hl-number", { hasText: "42" }).waitFor();
  console.log("PASS Chat fenced code block is syntax highlighted");
  await page.mouse.move(195, 300);
  await page.mouse.wheel(0, -10_000);
  for (const alt of ["Chat relative", "Chat absolute", "Chat URI", "Chat encoded"]) {
    const image = page.locator(`.chat-transcript img.markdown-image[alt="${alt}"]`);
    await page.waitForFunction((alt) => {
      const image = document.querySelector<HTMLImageElement>(`.chat-transcript img.markdown-image[alt="${alt}"]`);
      if (image) image.loading = "eager";
      return image?.complete && image.naturalWidth > 0;
    }, alt, { timeout: 10_000 });
    assert.equal(await image.evaluate((node: HTMLImageElement) => node.naturalWidth), 240);
    const url = new URL((await image.getAttribute("src"))!, origin);
    assert.equal(url.pathname, "/api/fs/file");
    assert.equal(url.searchParams.get("path"), join(root, alt === "Chat encoded" ? "chart #? % 한글.svg" : "preview.svg"));
    assert.equal(url.searchParams.get("pane_id"), pane);
  }
  for (const name of ["Chat missing", "Chat text", "Chat external"]) {
    await page.getByRole(name === "Chat external" ? "link" : "button", { name, exact: true }).waitFor();
    assert.equal(await page.locator(`img[alt="${name}"]`).count(), 0, `${name} stays a link`);
  }
  console.log("PASS Chat local Markdown images load from the pane cwd, absolute paths and file URIs; unresolved and external images stay links");

  const codeText = await page.locator(".markdown-code .hl-code").first().innerText();
  if (codeText !== "const answer = 42;\n\nexport { answer };") throw new Error(`Chat code block text lost its blank line: ${JSON.stringify(codeText)}`);
  console.log("PASS Chat code block keeps its blank line in the text");
  const checkCodeFidelity = async (mode: string) => {
    for (const [index, source] of fidelitySources.entries()) {
      const block = page.locator(".markdown-code").nth(3 + index);
      assert.equal(await block.locator("code").textContent(), source, `${mode}: source whitespace`);
      // found and selected in one task: an answer's Markdown is drawn again once the pane's skill
      // list arrives (Markdown.tsx), which can fall between a locator's element handle and a later
      // call on it and leave that handle on a detached <pre>
      const selections = await page.evaluate(({ nth, source }) => {
        const pre = document.querySelectorAll(".markdown-code")[nth]!.querySelector("pre")!;
        const selection = window.getSelection()!;
        const select = (node: Node) => {
          const range = document.createRange(); range.selectNodeContents(node);
          selection.removeAllRanges(); selection.addRange(range);
          return selection.toString();
        };
        const actual = select(pre);
        const baseline = document.createElement("pre");
        const code = document.createElement("code"); code.textContent = source;
        baseline.append(code); document.body.append(baseline);
        const expected = select(baseline);
        baseline.remove(); selection.removeAllRanges();
        return { actual, expected };
      }, { nth: 3 + index, source });
      assert.equal(selections.actual, selections.expected, `${mode}: selection matches native pre/code`);
    }
    if (process.env.UI_EVIDENCE_DIR) {
      mkdirSync(process.env.UI_EVIDENCE_DIR, { recursive: true });
      const clip = await page.evaluate(() => {
        const block = document.querySelectorAll(".markdown-code")[3]!;
        block.scrollIntoView({ block: "nearest" });
        const { x, y, width, height } = block.getBoundingClientRect();
        return { x, y, width, height };
      });
      await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `code-fidelity-${mode}.png`), clip });
    }
    console.log(`PASS ${mode}: trailing and interior blank lines match source and native selection`);
  };
  await checkCodeFidelity("highlight-on");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Keep my mobile draft");
  const chatUrl = page.url();
  await page.evaluate(() => {
    history.replaceState({ ...history.state, testMarker: "preserved" }, "");
    (window as unknown as { testDocument: string }).testDocument = "same-document";
  });
  const baseline = await page.evaluate(() => history.length);
  await videoLink.click();
  await preview.locator("video").waitFor();
  await page.waitForFunction(() => (document.querySelector("video")?.readyState ?? 0) >= 1);
  assert.equal(await page.evaluate(() => history.length), baseline + 1);
  const headerRow = await preview.locator(".file-viewer-header").evaluate((header) => {
    const middle = (element: Element | null) => { const box = element?.getBoundingClientRect(); return box ? box.top + box.height / 2 : NaN; };
    const meta = header.querySelector(".file-viewer-meta");
    return {
      title: middle(header.querySelector(".modal-title")),
      actions: middle(header.querySelector(".file-viewer-actions")),
      close: middle(header.querySelector(".file-viewer-close")),
      metaShown: meta !== null && getComputedStyle(meta).display !== "none",
    };
  });
  assert.ok(Math.abs(headerRow.title - headerRow.close) < 4 && Math.abs(headerRow.actions - headerRow.close) < 4,
    `a phone's file header keeps the name, the actions and Close on one row (${JSON.stringify(headerRow)})`);
  assert.equal(headerRow.metaShown, false, "a phone's file header leaves the size and folder out");
  if (process.env.UI_EVIDENCE_DIR) {
    mkdirSync(process.env.UI_EVIDENCE_DIR, { recursive: true });
    await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "mobile-video-open.png") });
  }
  // The Android system Back button uses this same browser history traversal.
  await page.goBack();
  await preview.waitFor({ state: "hidden" });
  assert.equal(page.url(), chatUrl);
  assert.equal(await composer.inputValue(), "Keep my mobile draft");
  assert.equal(await page.evaluate(() => (window as unknown as { testDocument: string }).testDocument), "same-document");
  assert.equal(await page.evaluate(() => history.state.testMarker), "preserved");
  await videoLink.waitFor();
  if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "mobile-back-to-chat.png") });
  console.log("PASS mobile Back closes a playable video and preserves the chat document and draft");

  await viewerWait("Forward restores the video", () => page.goForward(), () => preview.waitFor());
  await viewerWait("X closes the video", () => preview.getByRole("button", { name: "Close file", exact: true }).click(), () => preview.waitFor({ state: "hidden" }));
  await viewerWait("the link opens the video again", () => videoLink.click(), () => preview.waitFor());
  assert.equal(await page.evaluate(() => history.length), baseline + 1);
  await viewerWait("Escape closes the video", () => page.keyboard.press("Escape"), () => preview.waitFor({ state: "hidden" }));
  await viewerWait("the link opens the video once more", () => videoLink.click(), () => preview.waitFor());
  await viewerWait("a scrim press closes the video", () => page.locator(".file-viewer-scrim").evaluate((scrim) => scrim.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))),
    () => preview.waitFor({ state: "hidden" }));
  console.log("PASS Forward restores the viewer; X, Escape and scrim close consume its entry");

  await page.setViewportSize({ width: 320, height: 700 });
  const narrowGuide = page.getByRole("dialog", { name: "guide.md", exact: true });
  await page.getByRole("button", { name: "guide", exact: true }).click();
  await narrowGuide.locator(".file-viewer-header .file-viewer-close").waitFor();
  const narrowRow = await narrowGuide.locator(".file-viewer-header").evaluate((header) => {
    const box = (selector: string) => header.querySelector(selector)?.getBoundingClientRect();
    const title = box(".modal-title"), close = box(".file-viewer-close"), actions = box(".file-viewer-actions");
    return { titleWidth: title?.width ?? 0, titleMiddle: title ? title.top + title.height / 2 : NaN, closeMiddle: close ? close.top + close.height / 2 : NaN, actionsRight: actions?.right ?? NaN, closeLeft: close?.left ?? NaN };
  });
  assert.ok(Math.abs(narrowRow.titleMiddle - narrowRow.closeMiddle) < 4 && narrowRow.actionsRight <= narrowRow.closeLeft + 1,
    `a 320px Markdown header stays one row (${JSON.stringify(narrowRow)})`);
  assert.ok(narrowRow.titleWidth >= 64, `a 320px Markdown header leaves the name room (${narrowRow.titleWidth}px)`);
  await narrowGuide.getByRole("button", { name: "More", exact: true }).click();
  // allTextContents snapshots immediately; wait for the menu's focus effect before reading it.
  await narrowGuide.locator('[role="menuitem"]:focus').waitFor();
  assert.deepEqual((await narrowGuide.getByRole("menuitem").allTextContents()).map((item) => item.trim()), ["Open in a new tab", "Open raw file", "Download"]);
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Open in a new tab", "More's menu takes the focus on its first item");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Open raw file", "Down moves to the next item");
  if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "mobile-markdown-more-320.png") });
  await page.keyboard.press("Escape");
  await narrowGuide.getByRole("menu").waitFor({ state: "detached" });
  assert.equal(await narrowGuide.count(), 1, "Escape closes the More menu, not the file");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "More", "and gives the focus back to More");
  if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "mobile-markdown-320.png") });
  // the menu's own entry goes first: a Back pressed before that would leave it, with the file still up
  await sheetEntryLeft(page);
  await page.goBack();
  await narrowGuide.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 390, height: 844 });
  console.log("PASS a phone's Markdown header stays one row at 320px and keeps new tab, raw and download in More");

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await videoLink.click();
    await preview.waitFor();
    const previewEntry = await page.evaluate(() => history.state["ovis:file-preview"]);
    await openSettingsByKeys(page);
    const settings = page.getByRole("dialog", { name: "Settings", exact: true });
    await settings.waitFor();
    await page.waitForFunction(() => history.state?.["ovis:settings"] !== undefined);
    await sheetsSettled(page);
    const settingsClose = settings.getByRole("button", { name: "Close settings", exact: true });
    assert.equal(await settingsClose.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return Boolean(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest(".settings-dialog"));
    }), true, `Settings is above the preview at ${width}px`);
    if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `settings-over-preview-${width}.png`) });
    const focused: string[] = [];
    for (let press = 0; press < 3; press++) {
      await page.keyboard.press("Tab");
      focused.push(await page.evaluate(() => {
        const active = document.activeElement;
        return active?.closest(".settings-dialog") ? active.outerHTML.slice(0, 120) : `outside: ${active?.outerHTML.slice(0, 80)}`;
      }));
    }
    assert.ok(focused.every((entry) => !entry.startsWith("outside")), `Tab stays inside Settings at ${width}px: ${focused.join(" | ")}`);
    assert.ok(new Set(focused).size >= 2 && focused[0] !== focused[1], `Tab moves through Settings at ${width}px: ${focused.join(" | ")}`);
    const sentence = page.locator(".settings-help");
    assert.equal(await sentence.count(), width === 390 ? 0 : 1, `a setting's sentence shows only where the walk reached a setting, at ${width}px`);
    if (width !== 390) {
      await page.keyboard.press("Escape");
      await sentence.waitFor({ state: "detached" });
      assert.equal(await settings.isVisible(), true, `the first Escape closes the sentence, not Settings, at ${width}px`);
    }
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
    await page.waitForFunction(() => history.state?.["ovis:settings"] === undefined);
    await preview.waitFor();
    assert.deepEqual(await page.evaluate(() => history.state["ovis:file-preview"]), previewEntry, "Escape closes only Settings and preserves the preview entry");
    await preview.getByRole("button", { name: "Close file", exact: true }).click();
    await preview.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => history.state?.["ovis:file-preview"]), undefined, "one click on Close file consumes the preview entry");
    assert.equal(await composer.inputValue(), "Keep my mobile draft");

    await videoLink.click();
    await preview.waitFor();
    await openSettingsByKeys(page);
    await settings.waitFor();
    await page.waitForFunction(() => history.state?.["ovis:settings"] !== undefined);
    await page.goBack();
    await settings.waitFor({ state: "hidden" });
    await preview.waitFor();
    await preview.getByRole("button", { name: "Close file", exact: true }).click();
    await preview.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => (window as unknown as { testDocument: string }).testDocument), "same-document");
    console.log(`PASS Settings opens above the preview at ${width}px; Escape and Back preserve it, then X closes the file once`);
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await videoLink.click();
  await preview.waitFor();
  await openSettingsByKeys(page);
  const settingsOverPreview = page.getByRole("dialog", { name: "Settings", exact: true });
  await settingsOverPreview.waitFor();
  await openSettingsPage(page, "PCs & devices");
  await settingsOverPreview.getByRole("button", { name: "Add a connection", exact: true }).click();
  const connectDevice = page.getByRole("dialog", { name: "Add a connection", exact: true });
  await connectDevice.locator('.connect-tabs [data-tab="ssh"]').click();
  await connectDevice.getByLabel("Add another PC from this one", { exact: true }).fill("qa@pc.invalid");
  await connectDevice.locator(".connect-ssh-form").getByRole("button", { name: "Connect", exact: true }).click();
  const addPc = page.locator("dialog.machine-dialog");
  await addPc.waitFor();
  await settingsOverPreview.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".file-viewer").count(), 1, "the preview stays beneath Add PC");
  await page.waitForFunction(() => Boolean(document.activeElement?.closest("dialog.machine-dialog")));
  const addPcFocus: string[] = [];
  for (let press = 0; press < 3; press++) {
    await page.keyboard.press("Tab");
    addPcFocus.push(await page.evaluate(() => {
      const active = document.activeElement;
      return active?.closest("dialog.machine-dialog") ? active.outerHTML.slice(0, 120) : `outside: ${active?.outerHTML.slice(0, 80)}`;
    }));
  }
  assert.ok(addPcFocus.every((entry) => !entry.startsWith("outside")), `Tab stays inside Add PC over a preview: ${addPcFocus.join(" | ")}`);
  assert.ok(new Set(addPcFocus).size >= 2, `Tab moves through Add PC over a preview: ${addPcFocus.join(" | ")}`);
  const previewUnderAddPc = await page.evaluate(() => history.state["ovis:file-preview"]);
  await page.keyboard.press("Escape");
  await addPc.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".file-viewer").count(), 1, "Escape over Add PC leaves the preview beneath it");
  assert.deepEqual(await page.evaluate(() => history.state["ovis:file-preview"]), previewUnderAddPc, "Escape over Add PC preserves the preview entry");
  await preview.getByRole("button", { name: "Close file", exact: true }).click();
  await preview.waitFor({ state: "hidden" });
  console.log("PASS Add PC opened from Settings over a preview keeps Tab inside Add PC, and its Escape closes Add PC alone");

  await page.setViewportSize({ width: 1280, height: 800 });
  await openSettingsByKeys(page);
  const settingsAlone = page.getByRole("dialog", { name: "Settings", exact: true });
  await settingsAlone.waitFor();
  await page.waitForFunction(() => history.state?.["ovis:settings"] !== undefined);
  await page.keyboard.press("ControlOrMeta+Shift+K");
  const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
  const paletteSearch = palette.getByRole("searchbox", { name: "Search panes and actions", exact: true });
  await paletteSearch.waitFor();
  assert.equal(await paletteSearch.evaluate((input) => {
    const rect = input.getBoundingClientRect();
    return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === input;
  }), true, "the command palette is above Settings");
  if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "palette-over-settings-1280.png") });
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden" });
  await settingsAlone.waitFor();
  await page.keyboard.press("Escape");
  await settingsAlone.waitFor({ state: "hidden" });
  await page.waitForFunction(() => history.state?.["ovis:settings"] === undefined);
  console.log("PASS the command palette opens above Settings; Escape closes the palette, then Settings");

  await videoLink.click();
  await preview.waitFor();
  await openSettingsByKeys(page);
  await settingsAlone.waitFor();
  await page.waitForFunction(() => history.state?.["ovis:settings"] !== undefined);
  await page.keyboard.press("ControlOrMeta+Shift+K");
  await paletteSearch.waitFor();
  const topmost = (input: Element) => {
    const rect = input.getBoundingClientRect();
    return { above: document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === input, focused: document.activeElement === input };
  };
  await page.waitForFunction((input) => {
    const rect = input!.getBoundingClientRect();
    return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === input && document.activeElement === input;
  }, await paletteSearch.elementHandle(), { timeout: 5000 }).catch(() => undefined);
  if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "palette-over-settings-over-preview-1280.png") });
  assert.deepEqual(await paletteSearch.evaluate(topmost), { above: true, focused: true }, "the command palette is above Settings and the preview, and has focus");
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden" });
  await settingsAlone.waitFor();
  await preview.waitFor();
  await page.keyboard.press("Escape");
  await settingsAlone.waitFor({ state: "hidden" });
  await preview.waitFor();
  await preview.getByRole("button", { name: "Close file", exact: true }).click();
  await preview.waitFor({ state: "hidden" });
  console.log("PASS the command palette opens above Settings over a preview; Escape closes the palette, then Settings, then X the file");

  const textPopup = page.getByRole("dialog", { name: "notes.txt", exact: true });
  const setFileOpen = async (fileOpen: string | null) => {
    await page.evaluate((fileOpen) => {
      const { fileOpen: _, ...settings } = JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as Record<string, unknown>;
      localStorage.setItem("ovis:settings", JSON.stringify(fileOpen === null ? settings : { ...settings, fileOpen }));
    }, fileOpen);
    await reloadFollowingEnd(page);
  };
  await setFileOpen(null);
  await activateWithPaneDiagnostic(page, notesLink, "notes", pane);
  await textPopup.getByText("File preview history regression", { exact: true }).waitFor();
  assert.equal(await panel.count(), 0, "text starts in the popup at 1280px by default");
  await textPopup.getByRole("button", { name: "Close file", exact: true }).click();
  await textPopup.waitFor({ state: "detached" });
  await setFileOpen("panel");
  console.log("PASS by default a text file opens in the popup on a wide window");
  const beforePlacement = await page.evaluate(() => history.state);
  // setFileOpen reloaded the page: its follow to the end can take the link from under a pointer
  await activateWithPaneDiagnostic(page, videoLink, "demo video", pane);
  await page.locator(".modal.file-viewer video").waitFor();
  assert.equal(await panel.count(), 0, "video starts in the popup at 1280px");
  const videoHistoryLength = await page.evaluate(() => history.length);
  await preview.getByRole("button", { name: "Show beside the pane", exact: true }).click();
  await panel.locator("video").waitFor();
  assert.equal(await page.evaluate(() => history.length), videoHistoryLength, "moving a video adds no entry");
  if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "video-moved-to-panel-1280.png") });
  await panel.getByRole("button", { name: "Close file", exact: true }).click();
  await panel.waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => history.state), beforePlacement, "one Close consumes the moved video's entry");
  await notesLink.press("Enter");
  await panel.getByText("File preview history regression", { exact: true }).waitFor();
  const textHistoryLength = await page.evaluate(() => history.length);
  await panel.getByRole("button", { name: "Show as a popup", exact: true }).click();
  await textPopup.waitFor();
  assert.equal(await panel.count(), 0, "moving text removes its panel");
  await page.reload();
  await textPopup.getByText("File preview history regression", { exact: true }).waitFor();
  assert.equal(await panel.count(), 0, "reload keeps the explicit popup choice");
  if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "text-moved-to-popup-1280.png") });
  await page.goBack();
  await textPopup.waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => history.state), beforePlacement, "one Back consumes the moved text entry");
  await page.goForward();
  await textPopup.waitFor();
  await textPopup.getByRole("button", { name: "Show beside the pane", exact: true }).click();
  await panel.getByText("File preview history regression", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => history.length), textHistoryLength, "reload, Forward and moves add no entry");
  await panel.getByRole("button", { name: "Close file", exact: true }).click();
  await panel.waitFor({ state: "detached" });
  console.log("PASS video defaults to popup, text defaults to panel, both move, reload and Forward keep the choice, and Close/Back consume one entry");

  const panelWidth = () => panel.evaluate((element) => element.getBoundingClientRect().width);
  await notesLink.press("Enter");
  await panel.getByText("File preview history regression", { exact: true }).waitFor();
  assert.equal(await page.locator(".modal-scrim, .file-viewer-scrim, .modal.file-viewer, [aria-modal='true']").count(), 0, "a docked file has no scrim and no dialog");
  const paneBox = await page.locator(".app-body > .pane-column").boundingBox();
  const panelBox = await panel.boundingBox();
  assert.ok(paneBox && panelBox && paneBox.x + paneBox.width <= panelBox.x + 1, `the pane ends where the panel starts: ${JSON.stringify({ paneBox, panelBox })}`);
  if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "file-panel-docked-1280.png") });
  // a click on the pane lands in it (Playwright refuses a click a layer would take), and the panel stays
  await composer.click();
  assert.equal(await composer.evaluate((input) => document.activeElement === input), true, "the pane beside the panel takes a click");
  assert.equal(await panel.count(), 1, "a click in the pane leaves the panel open");
  assert.equal(await composer.inputValue(), "Keep my mobile draft");
  await panel.locator(".file-panel-resizer").focus();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => history.state?.["ovis:file-preview"]), undefined, "Escape in the panel consumes the preview entry");
  // A history traversal removes the panel and restores focus: detachment alone is not the
  // focus signal. Keep the focus assertion, but wait for the state it actually checks.
  await page.waitForFunction((link) => document.activeElement === link, await notesLink.elementHandle());
  assert.equal(await notesLink.evaluate((link) => document.activeElement === link), true, "Escape in the panel returns the focus to the link that opened the file");
  await notesLink.press("Enter");
  await panel.getByText("File preview history regression", { exact: true }).waitFor();
  const before = await panelWidth();
  const grip = await panel.locator(".file-panel-resizer").boundingBox();
  assert.ok(grip, "the panel's edge is laid out");
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 - 100, grip.y + grip.height / 2, { steps: 5 });
  await page.mouse.up();
  const stored = Number(await (await page.waitForFunction(() => localStorage.getItem("ovis:file-panel-width"))).jsonValue());
  assert.ok(Math.abs(stored - (before + 100)) <= 2, `dragging the edge 100px widens the panel 100px: ${before} -> ${stored}`);
  await page.waitForFunction((want) => Math.abs((document.querySelector("aside.file-panel")?.getBoundingClientRect().width ?? 0) - want) <= 1, stored);
  await reloadFollowingEnd(page);
  await panel.getByText("File preview history regression", { exact: true }).waitFor();
  assert.ok(Math.abs(await panelWidth() - stored) <= 1, `a reload keeps the dragged width: ${await panelWidth()} vs ${stored}`);
  await panel.locator(".file-panel-resizer").dblclick();
  await page.waitForFunction(() => localStorage.getItem("ovis:file-panel-width") === null);
  await page.waitForFunction((want) => Math.abs((document.querySelector("aside.file-panel")?.getBoundingClientRect().width ?? 0) - want) <= 1, before);
  await panel.getByRole("button", { name: "Close file", exact: true }).click();
  await panel.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => history.state?.["ovis:file-preview"]), undefined, "Close file consumes the preview entry");
  console.log("PASS from 980px a file is a panel beside the pane: no scrim, the pane takes clicks, its edge drags and keeps its width, Escape inside and Close file close it");
  // a page the reader navigates inside its frame (a click on its table of contents; a script setting
  // location.hash once the page has loaded does the same) puts an entry of its own above the
  // preview's in the session history: Close file and Escape must still close the panel and consume
  // the preview's entry, not step the frame back and leave the panel there (#1203)
  for (const close of ["Close file", "Escape"]) {
    await activateInTranscript(page, contentsLink);
    const framed = page.frameLocator(".file-viewer-page");
    await panel.getByRole("button", { name: "Run scripts", exact: true }).click();
    await framed.getByText("contents ran", { exact: true }).waitFor();
    const opened = await page.evaluate(() => history.length);
    // the frame's own navigation is under test, not where the panel lays the frame out: a pointer
    // aimed at the link while the panel settles can miss it, and no entry is made
    await framed.locator("#toc").dispatchEvent("click");
    await page.waitForFunction((length) => history.length === length + 1, opened);
    if (close === "Escape") { await panel.locator(".file-panel-resizer").focus(); await page.keyboard.press("Escape"); }
    else await panel.getByRole("button", { name: "Close file", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => history.state?.["ovis:file-preview"]), undefined, `${close} consumes the preview entry under a page the reader navigated inside its frame`);
  }
  console.log("PASS from 980px a page the reader navigated inside its frame still closes on Close file and Escape, consuming the preview's entry");
  await openFiles(page);
  await filesDialog.getByRole("button", { name: /preview\.webm/ }).click();
  await page.locator(".modal.file-viewer video").waitFor();
  assert.equal(await filesDialog.count(), 1, "a media popup stacks over Files");
  await preview.getByRole("button", { name: "Close file", exact: true }).click();
  return reader;
}

export type FileViewerReader = Awaited<ReturnType<typeof fileViewerReader>>;

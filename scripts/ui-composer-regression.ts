/**
 * The desktop page's composer of scripts/ui-regression.ts, in three runs, each in the order it was: Settings and alerts
 * (its `main` part, after the main part's start), the pending protocol, held input and quick replies (its `queue`
 * part), and IME commits, drafts, attachments and their paths (its `uploads` part). `a` is the part's desktop page.
 */
import { CLAUDE_RECORDER } from "./claude-recorder.ts";
import assert from "node:assert/strict";
import { mkdirSync, copyFileSync, chmodSync, writeFileSync, existsSync, readFileSync, truncateSync } from "node:fs";
import { join } from "node:path";
import type { Request as BrowserRequest, Response as BrowserResponse } from "playwright-core";
import { workspaceCreate, herdrRpc } from "../apps/host/herdr/client.ts";
import { MAX_ATTACHMENT_BYTES } from "../packages/protocol/attachments.ts";
import { alertsState, alertsOffMarked, runMoreItem } from "./header-more.ts";
import { openSettingsPage } from "./settings-page.ts";
import { watchCsp } from "./csp-violations.ts";
import { appContext } from "./app-context.ts";
import type { UiShared, UiSetup, UiDesktopPage } from "./ui-regression.ts";

/** A foreground Pi on paneA, its session reported and idle: the real agent a queued message is sent to. */
export async function startPi(m: UiShared, s: UiSetup): Promise<void> {
  const { until, root } = m;
  const { paneA } = s;
  // Layout needs an empty shell. Clear the earlier IME input before starting Pi for the real send.
  const profile = join(root, "a");
  const program = join(profile, "pi");
  copyFileSync(process.execPath, program);
  const fixture = join(import.meta.dir, "fixtures", "queue-pi.ts");
  await herdrRpc("pane.send_text", { pane_id: paneA, text: "\x03" });
  await herdrRpc("pane.send_text", { pane_id: paneA, text: `PI_CODING_AGENT_DIR='${profile}' '${program}' '${fixture}'\n` });
  const session = join(profile, "sessions", "test.jsonl");
  await until(() => existsSync(session), "foreground Pi ready");
  const piReport = { pane_id: paneA, source: "herdr:pi", agent: "pi", agent_session_path: session };
  const seq = Date.now() * 1000;
  await herdrRpc("pane.report_agent_session", { ...piReport, seq, session_start_source: "startup" });
  await herdrRpc("pane.report_agent", { ...piReport, seq: seq + 1, state: "idle" });
}

/** The `main` part's composer, after its start: Settings, the sidebar's edge and rows, updates and alerts. */
export async function uiComposerStart(m: UiShared, s: UiSetup, a: UiDesktopPage) {
  const { until, evidenceDirectory, watchBrowserEvidence, csp } = m;
  const { origin, browser } = s;
  const { composer, page, context, setPageHidden } = a;
  // the main part's statements as they stood in its block there
  {
    await composer.fill("");
    console.log("PASS pane shortcut from the empty message box; a draft keeps text selection until none is left that way");
    console.log("PASS terminal clipboard paste sends text once and preserves Ctrl+C");

    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    await page.getByRole("dialog", { name: "Settings" }).waitFor();
    await page.getByRole("button", { name: "Light", exact: true }).click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    await page.getByRole("button", { name: "Close settings", exact: true }).click();
    console.log("PASS settings shortcut and theme");

    assert.equal(await page.locator(".sidebar").getByRole("button", { name: "Add PC", exact: true }).count(), 0, "the sidebar has no Add PC button");
    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(page, "PCs & devices");
    await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Add a connection", exact: true }).click();
    const connectSheet = page.getByRole("dialog", { name: "Add a connection", exact: true });
    await connectSheet.locator('.connect-tabs [data-tab="ssh"]').click();
    const sshAdd = connectSheet.locator(".connect-ssh-form").getByRole("button", { name: "Connect", exact: true });
    assert.equal(await sshAdd.isDisabled(), true, "Connect waits for an address");
    await connectSheet.getByLabel("Add another PC from this one", { exact: true }).fill("qa@pc.invalid");
    await sshAdd.click();
    await page.getByRole("dialog", { name: "Add PC", exact: true }).waitFor();
    assert.equal(await page.getByRole("dialog", { name: "Add PC", exact: true }).getByLabel("SSH alias or user@address", { exact: true }).inputValue(), "qa@pc.invalid", "Add PC opens with the typed address");
    assert.equal(await connectSheet.count(), 0, "Add PC closes the Add a connection sheet");
    assert.equal(await page.getByRole("dialog", { name: "Settings" }).count(), 0, "Add PC closes Settings");
    await page.getByRole("button", { name: "Close PC setup", exact: true }).click();
    await page.getByRole("dialog", { name: "Add PC", exact: true }).waitFor({ state: "hidden" });
    await until(async () => await page.evaluate(() => document.activeElement?.matches(".sidebar-toggle, .drawer-toggle") ?? false), "focus returns to the workspace-list toggle after Add PC closes");
    console.log("PASS Add PC opens from Settings, and the sidebar has no top bar");

    const sidebarWidths = () => page.evaluate(() => ({
      sidebar: Math.round(document.querySelector(".sidebar")!.getBoundingClientRect().width),
      header: Math.round(document.querySelector(".header-side")!.getBoundingClientRect().width),
      stored: localStorage.getItem("ovis:sidebar-width"),
    }));
    const defaultWidths = await sidebarWidths();
    assert.equal(defaultWidths.stored, null, "no sidebar width is stored before the edge is dragged");
    const resizer = page.getByRole("separator", { name: "Resize sidebar", exact: true });
    const edge = (await resizer.boundingBox())!;
    await page.mouse.move(edge.x + edge.width / 2, 400);
    await page.mouse.down();
    await page.mouse.move(edge.x + edge.width / 2 + 80, 400, { steps: 4 });
    await page.mouse.up();
    const dragged = await sidebarWidths();
    assert.equal(dragged.sidebar, defaultWidths.sidebar + 80, "the sidebar follows its dragged edge");
    assert.equal(dragged.header, dragged.sidebar, "the sidebar's top row in the header keeps the sidebar's width");
    assert.equal(dragged.stored, String(dragged.sidebar), "the dragged width is kept on this device");
    await resizer.focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal((await sidebarWidths()).sidebar, dragged.sidebar - 16, "an arrow key moves the focused edge one step");
    assert.equal(await resizer.getAttribute("aria-valuenow"), String(dragged.sidebar - 16));
    const wide = page.viewportSize()!;
    await page.setViewportSize({ width: 900, height: wide.height });
    await until(async () => await resizer.getAttribute("aria-valuemax") === "450", "the edge's upper limit follows the window");
    await page.setViewportSize(wide);
    await until(async () => await resizer.getAttribute("aria-valuemax") !== "450", "the limit returns with the window");
    await resizer.dblclick();
    assert.deepEqual(await sidebarWidths(), defaultWidths, "a double-click goes back to the default width and forgets the stored one");
    console.log("PASS the sidebar's edge drags, steps from the keyboard, remembers its width and resets on a double-click");

    const oneLineHeight = await page.locator(".workspace-header").first().evaluate((row) => row.getBoundingClientRect().height);
    const oneLineAgentHeight = await page.locator(".agents-sidebar .agent-row").first().evaluate((row) => row.getBoundingClientRect().height);
    assert.equal(await page.locator(".workspace-copy.is-two-line").count(), 0, "rows are one line until two are chosen");
    assert.equal(await page.locator(".agents-sidebar.is-one-line").count(), 1, "agent rows follow the one-line choice");
    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    const rowsSetting = page.locator('.settings-dialog .segmented[aria-label="Sidebar rows"]');
    await rowsSetting.getByRole("button", { name: "Two lines", exact: true }).click();
    await page.locator(".workspace-copy.is-two-line").first().waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").sidebarRows), "two");
    assert.ok(await page.locator(".workspace-header").first().evaluate((row) => row.getBoundingClientRect().height) > oneLineHeight, "a two-line row is taller");
    await page.locator(".agents-sidebar.is-one-line").waitFor({ state: "detached" });
    assert.ok(await page.locator(".agents-sidebar .agent-row").first().evaluate((row) => row.getBoundingClientRect().height) > oneLineAgentHeight, "a two-line agent row is taller");
    await rowsSetting.getByRole("button", { name: "One line", exact: true }).click();
    await page.locator(".workspace-copy.is-two-line").first().waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Close settings", exact: true }).click();
    console.log("PASS sidebar rows switch between one line and two");

    let releaseCheck!: () => void;
    const checkGate = new Promise<void>((resolve) => { releaseCheck = resolve; });
    const idleStatus = { managed: true, auto_update: false, phase: "idle", current_revision: null, latest_revision: null, current_version: "0.0.0", latest_version: "0.0.0", available: false, checked_at: new Date().toISOString(), blocked_reason: null, error: null };
    await page.route("**/api/updates", (route) => route.fulfill({ json: idleStatus }));
    await page.route("**/api/updates/check", async (route) => { await checkGate; await route.fulfill({ json: { ok: true } }); });
    for (const deadline = Date.now() + 10_000; ;) {
      const restarted = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/updates", { timeout: 2_000 }).then(() => true, () => false);
      await setPageHidden(true);
      await setPageHidden(false);
      if (await restarted) break;
      assert.ok(Date.now() < deadline, "a hide and a show restart the update status poll");
    }
    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(page, "About");
    const checkUpdates = page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Check for updates", exact: true });
    await checkUpdates.waitFor();
    await checkUpdates.click();
    await until(() => checkUpdates.isDisabled(), "the check is pending");
    await setPageHidden(true);
    releaseCheck();
    await page.waitForTimeout(300);
    await setPageHidden(false);
    await until(async () => !(await checkUpdates.isDisabled()), "an answer that came while hidden releases the update buttons");
    await page.getByRole("button", { name: "Close settings", exact: true }).click();
    await page.unroute("**/api/updates/check");
    await page.unroute("**/api/updates");
    console.log("PASS an update answer that arrives while the page is hidden releases the buttons");

    assert.equal(await page.locator(".app-header .bell-button, .app-header .new-tab-button").count(), 0, "Alerts and New tab are not header buttons");
    const filesButton = page.locator(".app-header .header-files-button");
    assert.equal(await filesButton.getAttribute("aria-label"), "Browse files", "a computer's header has its own Files button");
    await page.locator(".header-more-button").click();
    await page.locator('.row-menu [role="menuitem"]').first().waitFor();
    assert.equal(await page.locator('.row-menu [role="menuitem"]', { hasText: "Browse files" }).count(), 0, "Files left the More menu on a computer");
    await page.keyboard.press("Escape");
    await page.locator(".row-menu").waitFor({ state: "detached" });
    await filesButton.click();
    await page.getByRole("dialog", { name: "Files", exact: true }).waitFor();
    await page.getByRole("button", { name: "Close files", exact: true }).click();
    await page.getByRole("dialog", { name: "Files", exact: true }).waitFor({ state: "detached" });
    // before the permission question is answered the item already reads as on: in-app alerts show
    assert.equal(await alertsState(page), "On in the app");
    assert.equal(await alertsOffMarked(page), false, "alerts that are on leave the More button unmarked");
    await context.grantPermissions(["notifications"], { origin });
    await runMoreItem(page, "Alerts");
    await until(async () => await alertsState(page) !== "On in the app", "the item's tap takes the permission");
    assert.match(await alertsState(page), /^On[ ,]/);
    assert.equal(await alertsOffMarked(page), false);
    await runMoreItem(page, "Alerts");
    await until(async () => await alertsState(page) === "Off on this device", "alerts off");
    assert.equal(await alertsOffMarked(page), true, "alerts that are off mark the More button, in its dot and its name");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").alertsOn), false);
    assert.equal(await page.evaluate(async () => (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()) ?? null), null, "turning alerts off drops the push subscription");
    await runMoreItem(page, "Alerts");
    await until(async () => /^On[ ,]/.test(await alertsState(page)), "alerts on again");
    assert.equal(await alertsOffMarked(page), false);
    console.log("PASS the Alerts item turns alerts off and on again");

    const blocked = await appContext(browser, { viewport: { width: 1280, height: 800 } });
    await blocked.addInitScript(() => {
      if (!localStorage.getItem("ovis:settings")) localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
      Object.defineProperty(Notification, "permission", { configurable: true, get: () => "denied" });
    });
    const blockedPage = await blocked.newPage();
    const blockedEvidence = evidenceDirectory ? await watchBrowserEvidence(blocked, blockedPage, "blocked-notifications") : undefined;
    csp.push(await watchCsp(blockedPage));
    await blockedPage.goto(origin);
    await blockedPage.locator(".header-more-button").waitFor();
    assert.equal(await alertsState(blockedPage), "On in the app");
    assert.equal(await alertsOffMarked(blockedPage), false);
    await runMoreItem(blockedPage, "Alerts");
    await until(async () => await alertsState(blockedPage) === "Off on this device", "blocked alerts off");
    assert.equal(await alertsOffMarked(blockedPage), true);
    assert.equal(await blockedPage.evaluate(() => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").alertsOn), false);
    await runMoreItem(blockedPage, "Alerts");
    await until(async () => await alertsState(blockedPage) === "On in the app", "blocked alerts on again");
    assert.equal(await alertsOffMarked(blockedPage), false);
    if (blockedEvidence) await blockedEvidence.finish();
    await blocked.close();
    console.log("PASS a device that blocks notifications keeps the Alerts item as the switch for in-app alerts");
  }
}

/**
 * The `queue` part's composer: the pending protocol on a workspace of its own whose Claude is a byte recorder, the
 * legacy held queue and the chat lane's widths, and quick replies. What it returns is that workspace and its reads.
 */
export async function uiComposerQueue(m: UiShared, s: UiSetup, a: UiDesktopPage) {
  const { until, root, workspaces, NO_SEND_WAIT_MS } = m;
  const { paneA, paneB } = s;
  const { composer, page, pendingReady, inputs, pendingActions, sockets, routed, heldReceipts } = a;
  {
    // The pending protocol has a real foreground agent and an owned byte recorder: merely
    // reporting an idle shell as working would not prove that server-side queueing happened.
    const pendingCwd = join(root, "pending"); mkdirSync(pendingCwd);
    const pendingWorkspace = await workspaceCreate({ cwd: pendingCwd, label: "ovis-test-browser-pending" });
    workspaces.push(pendingWorkspace.workspace.workspace_id);
    const pendingPane = pendingWorkspace.root_pane.pane_id;
    const pendingProgram = join(root, "claude"); copyFileSync(process.execPath, pendingProgram); chmodSync(pendingProgram, 0o755);
    const pendingLog = join(root, "pending-input.jsonl");
    const pendingScreen = join(root, "pending-screen.txt"); writeFileSync(pendingScreen, "");
    const pendingScript = join(root, "pending-agent.cjs");
    writeFileSync(pendingScript, `${CLAUDE_RECORDER}
recordClaudeSession();
const fs=require("node:fs");const log=process.argv[2],screen=process.argv[3];process.stdin.setRawMode(true);process.stdin.resume();process.stdout.write("\\x1b[?2004h\\n› Message\\n",()=>fs.writeFileSync(log,""));process.stdin.on("data",c=>{if(c.includes(3))process.exit(0);if(c.includes(13))fs.writeFileSync(screen,"");fs.appendFileSync(log,JSON.stringify(c.toString("utf8"))+"\\n");});let shown="";setInterval(()=>{const next=fs.readFileSync(screen,"utf8");if(next!==shown){shown=next;process.stdout.write("\\x1b[2J\\x1b[H"+next);}},20);`);
    await herdrRpc("pane.send_text", { pane_id: pendingPane, text: `env CLAUDE_CONFIG_DIR='${pendingCwd}' '${pendingProgram}' '${pendingScript}' '${pendingLog}' '${pendingScreen}'\n` });
    await until(() => existsSync(pendingLog), "pending byte recorder started");
    const pendingBytes = () => readFileSync(pendingLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string).join("");
    const reportPending = (state: string) => herdrRpc("pane.report_agent", { pane_id: pendingPane, source: "manual", agent: "claude", state });
    await reportPending("working");
    await page.locator(`.pane-select[title^="${pendingPane} —"]`).click();
    await page.locator(".view-switch").getByRole("button", { name: "Chat", exact: true }).click();
    await page.locator('.composer-status[data-status="working"]').waitFor();
    await until(async () => await page.locator(".composer-agent-label").innerText() === "Claude", "foreground agent identity reached the composer");
    await pendingReady(pendingPane);
    const pendingRows = page.locator(".pending-messages .pending-message");
    const queuedTexts = ["first pending browser message", "# second pending message", "# third pending message"];
    for (const [index, text] of queuedTexts.entries()) {
      await composer.fill(text);
      assert.equal(await page.getByRole("button", { name: "Stop agent", exact: true }).count(), 0, "typing replaces Stop with Send");
      assert.equal(await page.getByRole("button", { name: "Queue message", exact: true }).count(), 0, "there is no separate Queue control");
      const hold = index === 2;
      if (hold) await composer.press("Alt+Enter");
      else await page.getByRole("button", { name: "Send message", exact: true }).click();
      await until(async () => await pendingRows.count() === index + 1 && await composer.inputValue() === "", "server accepted pending input");
      assert.equal(inputs.at(-1)?.pane_id, pendingPane);
      assert.equal(inputs.at(-1)?.delivery, hold ? "hold" : "queue");
    }
    assert.deepEqual(await pendingRows.locator(".pending-message-bubble").allTextContents(), queuedTexts);
    assert.equal(pendingBytes(), "", "accepted pending messages have not reached the pty");
    assert.equal(await page.getByRole("button", { name: "Stop agent", exact: true }).count(), 1, "empty working composer returns to Stop");
    assert.equal(await page.locator(".composer-action").count(), 1, "one primary action");
    const actionsBeforeTextClick = pendingActions.length;
    await pendingRows.locator(".pending-message-bubble").first().click();
    await page.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: clicking pending text may trigger no action
    assert.equal(pendingActions.length, actionsBeforeTextClick, "pending message text is selectable, not a send action");
    assert.equal(pendingBytes(), "");
    await reportPending("blocked"); await page.locator('.composer-status[data-status="blocked"]').waitFor();
    await page.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: blocked status may not advance pending input
    assert.equal(pendingBytes(), "", "blocked status never advances pending input");
    assert.equal(await pendingRows.count(), 3);
    await reportPending("working"); await page.locator('.composer-status[data-status="working"]').waitFor();
    await pendingRows.first().getByRole("button", { name: /^Send now:/ }).press("Enter");
    await until(async () => await pendingRows.count() === 2 && pendingBytes().endsWith("\r"), "explicit Send now delivered one item");
    assert.equal(pendingBytes(), `\u001b[200~${queuedTexts[0]}\u001b[201~\r`);
    assert.equal(pendingActions.at(-1)?.pane_id, pendingPane);
    assert.equal(await pendingRows.first().getByRole("button", { name: /^Send now:/ }).evaluate((button) => button === document.activeElement), true, "a removed keyboard action hands focus to the next pending action");
    await composer.fill("/he");
    await composer.press("Escape");
    await page.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: the first Escape may send nothing
    assert.equal(pendingBytes(), `\u001b[200~${queuedTexts[0]}\u001b[201~\r`, "the first Escape on a command being completed only puts the completion away");
    await composer.fill("a draft while the agent works");
    assert.equal(await page.getByRole("button", { name: "Stop agent", exact: true }).count(), 0);
    await composer.press("Escape");
    await until(() => inputs.at(-1)?.stop === true && pendingBytes() === `\u001b[200~${queuedTexts[0]}\u001b[201~\r\u001b`, "Escape with a draft sends a Stop frame and reaches the working agent");
    assert.deepEqual(inputs.at(-1), { type: "input", pane_id: pendingPane, text: "\u001b", stop: true }, "the composer's Stop goes out as a Stop");
    assert.equal(await composer.inputValue(), "a draft while the agent works", "Escape leaves the draft in the box");
    await composer.fill("");
    const sentBeforeSnapshot = inputs.length;
    const socketsBeforeReconnect = sockets.length;
    a.holdSnapshot = true;
    await routed.at(-1)!.close();
    await until(() => a.releaseFeatures !== null && a.releaseSnapshot !== null, "the reconnect's features and snapshot were held back");
    // the server can send its snapshot before the page has even sent its attach: the pane is
    // ready only once the new connection says so, not by the closed one's last word
    await until(() => sockets.length > socketsBeforeReconnect, "the page opened its new connection");
    await pendingReady(pendingPane);
    assert.equal(await page.locator('.pending-message[data-state="uncertain"]').count(), 1, "the automatic row awaits confirmation from the server");
    assert.equal(await page.locator('.pending-message[data-state="held"]').count(), 1, "Alt+Enter stays held");
    await composer.fill("sent before the snapshot");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    assert.equal(inputs.length, sentBeforeSnapshot, "the message waits for the frame that says what the bridge supports");
    a.releaseFeatures!();
    const beforeSnapshot = page.locator('.pending-message[data-state="queued"]').filter({ hasText: "sent before the snapshot" });
    await beforeSnapshot.waitFor();
    assert.notEqual(a.releaseSnapshot, null, "the snapshot was still held back when the message went");
    a.releaseSnapshot!();
    assert.equal(inputs.at(-1)?.delivery, "queue");
    assert.equal(await page.locator(".composer-note").count(), 0);
    await beforeSnapshot.getByRole("button", { name: "Discard", exact: true }).click();
    await until(async () => await pendingRows.count() === 2, "the live row was discarded on the bridge");
    assert.equal(pendingBytes(), `\u001b[200~${queuedTexts[0]}\u001b[201~\r\u001b`);
    const heldBeforeReload = heldReceipts.length;
    await page.reload(); await page.locator(".conn-live").waitFor();
    await until(async () => await pendingRows.count() === 2, "saved pending copies restored");
    assert.deepEqual(await pendingRows.locator(".pending-message-bubble").allTextContents(), queuedTexts.slice(1));
    await until(async () => await pendingRows.first().getAttribute("data-state") === "queued", "reload recovers the automatic message");
    assert.equal(await pendingRows.last().getAttribute("data-state"), "held");
    assert.equal(await pendingRows.first().getByRole("button", { name: /^Edit queued message:/ }).count(), 1);
    assert.equal(new Set(heldReceipts.slice(heldBeforeReload)).size, 1, "only the manual message has a held receipt");
    await reportPending("idle"); await page.locator('.composer-status:not([data-status="working"])').waitFor();
    await until(async () => await pendingRows.count() === 1 && pendingBytes().endsWith("\r"), "only the automatic row goes when the turn ends");
    assert.equal(await pendingRows.locator(".pending-message-bubble").innerText(), queuedTexts[2]);
    await pendingRows.getByRole("button", { name: "Discard", exact: true }).click();
    await until(async () => await pendingRows.count() === 0, "discard held copy");
    assert.equal(pendingBytes(), `\u001b[200~${queuedTexts[0]}\u001b[201~\r\u001b\u001b[200~${queuedTexts[1]}\u001b[201~\r`);
    console.log("PASS Send now delivers once, the next automatic message survives reload, and Alt+Enter stays held");

    await page.locator(`.pane-select[title^="${paneA} —"]`).click();
    // A legacy, targetless queue can be recovered on a labelled shell, but never in a Claude conversation.
    const report = (state: string) => herdrRpc("pane.report_agent", { pane_id: paneA, source: "manual", agent: "pi", state });
    await report("working");
    await page.evaluate(({ pane, texts }) => {
      localStorage.setItem(`ovis:queue:${pane}`, JSON.stringify({ version: 1, messages: texts.map((text, index) => ({ id: `legacy-browser-${index}`, text })) }));
    }, { pane: paneA, texts: ["printf 'browser-queue-ok\\n'", "# second queued message", "# third queued message"] });
    await page.reload(); await page.locator(".conn-live").waitFor();
    await until(async () => await page.locator(".composer-queue-text").count() === 3, "legacy held rows restored");
    assert.equal(await composer.inputValue(), "");
    await page.locator('.composer-status[data-status="working"]').waitFor();
    assert.equal(await page.getByRole("button", { name: "Stop agent", exact: true }).count(), 1);
    assert.equal(await page.locator(".composer-action").count(), 1, "one primary action beside legacy recovery");
    const heldBox = await page.locator(".composer-queue").boundingBox();
    const cardBox = await page.locator(".composer-surface").boundingBox();
    assert.ok(heldBox && cardBox);
    assert.equal(Math.round(heldBox.x), Math.round(cardBox.x));
    assert.equal(Math.round(heldBox.width), Math.round(cardBox.width));
    assert.match(await page.locator(".composer-queue-heading").innerText(), /Held until the agent is ready · 3 messages/);
    assert.equal(await page.locator(".composer-queue-toggle").count(), 0, "no prompt and no short phone: the rows are not folded");
    if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "multiple-queue.png") });
    const chatWidth = async (name: string): Promise<void> => {
      await page.keyboard.press("ControlOrMeta+Shift+Comma");
      await openSettingsPage(page, "Chat");
      await page.getByRole("group", { name: "Chat width", exact: true }).getByRole("button", { name, exact: true }).click();
      await page.getByRole("button", { name: "Close settings", exact: true }).click();
    };
    const laneColumn = async (): Promise<{ x: number; width: number; pane: number }> => {
      const pane = await page.locator(".terminal-stack.is-chat").boundingBox();
      const card = await page.locator(".composer-surface").boundingBox();
      assert.ok(pane && card);
      const [text, left, status, right] = await Promise.all([".composer-text", ".composer-controls-left", ".composer-status", ".composer-controls-right"]
        .map((selector) => page.locator(`.composer-surface > ${selector}`).boundingBox()));
      assert.ok(text && left && status && right, "the message box and the three cells of the controls row");
      assert.ok(Math.abs(text.x - card.x) <= 2.5 && Math.abs(text.width - card.width) <= 4, `.composer-text spans the box: ${JSON.stringify({ text, card })}`);
      assert.ok(Math.abs(left.x - card.x) <= 2.5 && Math.abs(status.x - (left.x + left.width)) <= 1 && Math.abs(right.x - (status.x + status.width)) <= 1
        && Math.abs(right.x + right.width - left.x - card.width) <= 4, `the controls row spans the box: ${JSON.stringify({ left, status, right, card })}`);
      for (const selector of [".composer-queue", ".chat-transcript"]) {
        await page.locator(selector).waitFor();
        const box = await page.locator(selector).boundingBox();
        assert.ok(box, selector);
        assert.equal(Math.round(box.x), Math.round(card.x), `${selector} starts on the box's edge`);
        assert.equal(Math.round(box.width), Math.round(card.width), `${selector} is as wide as the box`);
      }
      return { x: Math.round(card.x), width: Math.round(card.width), pane: Math.round(pane.width) };
    };
    // Pane A has no conversation to show: its first answer takes the empty list's .chat-transcript out of the page and
    // puts the notice's own in. A box read between the two is null, the removed element's (#4026).
    await page.locator(".chat-unavailable-reason").waitFor();
    const floor = await laneColumn();
    assert.ok(floor.pane < 1148, "71% of this pane is under the lane's floor");
    assert.equal(floor.width, 820);
    assert.ok(floor.width < floor.pane - 32, "the lane, not the pane, sets the column");
    await chatWidth("Narrow");
    assert.deepEqual(await laneColumn(), floor);
    await chatWidth("Wide");
    const gutters = await laneColumn();
    assert.equal(gutters.width, gutters.pane - 32, "the wide lane is wider than this pane: the column is the pane less its gutters");
    await chatWidth("Default");
    assert.deepEqual(await laneColumn(), floor);
    await page.setViewportSize({ width: 1920, height: 800 });
    await until(async () => Math.round((await page.locator(".composer-surface").boundingBox())?.width ?? 0) === 960, "the default lane grows to its 960px ceiling on a large window");
    assert.equal((await laneColumn()).width, 960);
    await page.setViewportSize({ width: 1280, height: 800 });
    await until(async () => Math.round((await page.locator(".composer-surface").boundingBox())?.width ?? 0) === 820, "the default lane returns to its floor");
    assert.deepEqual(await laneColumn(), floor);
    await page.locator(".composer-queue-text").nth(1).fill("# edited second message");
    await page.reload();
    await page.locator(".conn-live").waitFor();
    await until(async () => await page.locator(".composer-queue-text").count() === 3, "queue restored");
    assert.equal(await page.locator(".composer-queue-text").nth(1).inputValue(), "# edited second message");
    const lens = page.locator(".view-switch");
    await lens.getByRole("button", { name: "Terminal", exact: true }).click();
    await until(async () => await page.locator(".composer-queue").count() === 0, "queue hidden in the terminal lens");
    await lens.getByRole("button", { name: "Chat", exact: true }).click();
    await until(async () => await page.locator(".composer-queue-text").count() === 3, "queue back in the chat lens");
    await page.locator(`.pane-select[title^="${paneB} —"]`).click();
    await until(async () => await page.locator(".composer-queue-text").count() === 0, "other pane has no queue");
    await page.locator(`.pane-select[title^="${paneA} —"]`).click();
    await until(async () => await page.locator(".composer-queue-text").count() === 3, "owner queue restored");
    await page.getByRole("button", { name: "Discard", exact: true }).nth(2).click();
    const inputCount = inputs.length;
    await report("blocked");
    await page.locator('.composer-status[data-status="blocked"]').waitFor();
    await Bun.sleep(300);
    assert.equal(inputs.length, inputCount, "approval state must hold the queue");
    assert.equal(await page.locator(".composer-queue-text").count(), 2);
    await report("idle");
    await Bun.sleep(300);
    assert.equal(inputs.length, inputCount, "a status change must not dispatch held input");
    await startPi(m, s);
    await page.getByRole("button", { name: "Send now", exact: true }).first().click();
    await until(() => inputs.length > inputCount, "explicit queue send");
    assert.equal(inputs.at(-1)?.pane_id, paneA);
    await until(async () => await page.locator(".composer-queue-text").count() === 1, "only sent item removed");
    assert.equal(await page.locator(".composer-queue-text").inputValue(), "# edited second message");
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await page.locator(".composer-queue-text").waitFor({ state: "hidden" });
    console.log("PASS queue held through status changes and explicitly sent to its owner");

    const quickRow = async (show: boolean): Promise<void> => {
      await page.keyboard.press("ControlOrMeta+Shift+Comma");
      await openSettingsPage(page, "Chat");
      const toggle = page.getByRole("switch", { name: "Show above the message box", exact: true });
      if ((await toggle.getAttribute("aria-checked")) !== String(show)) await toggle.click();
      await page.getByRole("button", { name: "Close settings", exact: true }).click();
    };
    assert.equal(await page.locator(".composer-quick").count(), 0);
    assert.equal(await page.locator(".composer-quick-toggle").count(), 0);
    await quickRow(true);
    await chatWidth("Narrow");
    const quickBox = await page.locator(".composer-quick").boundingBox();
    const surfaceBox = await page.locator(".composer-surface").boundingBox();
    const composerBox = await page.locator(".composer").boundingBox();
    assert.ok(quickBox && surfaceBox && composerBox);
    assert.ok(surfaceBox.width < composerBox.width - 32, "the box is held to the lane, narrower than the pane");
    assert.equal(Math.round(quickBox.x), Math.round(surfaceBox.x));
    assert.equal(Math.round(quickBox.width), Math.round(surfaceBox.width));
    await chatWidth("Default");
    await composer.fill("draft stays");
    const quickCount = inputs.length;
    await page.getByRole("group", { name: "Quick replies", exact: true }).getByRole("button", { name: "continue", exact: true }).click();
    await until(() => inputs.length > quickCount, "quick reply send");
    assert.equal(inputs.at(-1)?.pane_id, paneA);
    assert.match(inputs.at(-1)!.text, /^continue/);
    assert.equal(await composer.inputValue(), "draft stays");
    await page.locator(`.pane-select[title^="${pendingPane} —"]`).click();
    await reportPending("working");
    await page.locator('.composer-status[data-status="working"]').waitFor();
    await pendingReady(pendingPane);
    await composer.fill("draft stays");
    const beforeQuickQueue = pendingBytes();
    await page.getByRole("group", { name: "Quick replies", exact: true }).getByRole("button", { name: "retry", exact: true }).click();
    await until(async () => await pendingRows.count() === 1, "quick reply accepted as pending");
    assert.equal(await pendingRows.locator(".pending-message-bubble").textContent(), "retry");
    assert.equal(await composer.inputValue(), "draft stays");
    assert.equal(pendingBytes(), beforeQuickQueue, "working quick reply is not immediate input");
    await pendingRows.getByRole("button", { name: "Discard", exact: true }).click();
    await until(async () => await pendingRows.count() === 0, "quick reply discarded by id");
    await quickRow(false);
    assert.equal(await page.locator(".composer-quick").count(), 0);
    await composer.fill("");
    await reportPending("idle");
    await page.locator('.composer-status:not([data-status="working"])').waitFor();
    await page.locator(`.pane-select[title^="${paneA} —"]`).click();
    assert.equal(await composer.inputValue(), "draft stays", "the other pane's draft stayed with it");
    await composer.fill("");
    console.log("PASS quick replies send as typed, queue mid-turn, and leave the draft");
    return { pendingPane, reportPending, pendingRows, pendingScreen, pendingWorkspace, pendingBytes };
  }
}
export type UiComposerQueue = Awaited<ReturnType<typeof uiComposerQueue>>;

/** The `uploads` part's composer: IME commits, drafts that stay with their panes, uploads and the paths they place. */
export async function uiComposerFiles(m: UiShared, s: UiSetup, a: UiDesktopPage) {
  const { until, root, NO_SEND_WAIT_MS, IME_ENTER, releases } = m;
  const { paneA, paneB } = s;
  const { composer, page, inputs, selectPane } = a;
  {
    // the Enter that commits an IME candidate is not a send: WebKit can deliver it after
    // compositionend, with isComposing false and key code 229
    await composer.fill("한글 조합");
    const imeInputs = inputs.length;
    await composer.dispatchEvent("keydown", IME_ENTER);
    await page.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: an IME Enter may send nothing
    assert.equal(inputs.length, imeInputs);
    assert.equal(await composer.inputValue(), "한글 조합");
    await composer.fill("");
    console.log("PASS the composer keeps an IME's committing Enter");

    assert.equal(await page.getByRole("button", { name: "Report a problem", exact: true }).count(), 0, "no report action");

    await composer.fill("draft for A");
    await selectPane(paneB);
    assert.equal(await composer.inputValue(), "");
    await composer.fill("draft for B");
    await selectPane(paneA);
    assert.equal(await composer.inputValue(), "draft for A");
    console.log("PASS drafts stay with their panes");


    for (const returnBeforeAck of [false, true]) {
      await composer.fill("# confirmed draft");
      a.holdSubmitResult = true;
      await page.getByRole("button", { name: "Send message", exact: true }).click();
      await until(() => a.releaseSubmitResult !== null, "held submit acknowledgement");
      await selectPane(paneB);
      assert.equal(await composer.inputValue(), "draft for B");
      if (returnBeforeAck) {
        await selectPane(paneA);
        assert.equal(await page.getByRole("button", { name: "Send message", exact: true }).isDisabled(), true);
        await composer.fill("# confirmed draft plus unsent text");
      }
      a.releaseSubmitResult!();
      if (!returnBeforeAck) await selectPane(paneA);
      await until(async () => await composer.inputValue() === (returnBeforeAck ? " plus unsent text" : ""), "only acknowledged text leaves the draft");
    }
    if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "composer-acknowledged-draft.png") });
    await composer.fill("draft for A");
    console.log("PASS successful sends settle after switching panes and preserve edits made after returning");

    let releaseImage!: () => void;
    const imageGate = new Promise<void>((resolve) => { releaseImage = resolve; });
    releases.push(releaseImage);
    const uploads: string[] = [];
    await page.route("**/api/pane/image", async (route) => {
      uploads.push(route.request().postDataJSON().pane_id);
      await imageGate;
      await route.continue();
    });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS1kAAAAASUVORK5CYII=", "base64");
    await page.locator('input[type="file"]').setInputFiles(["first", "second", "third", "fourth"].map((name) => ({ name: `${name}.png`, mimeType: "image/png", buffer: png })));
    await until(() => uploads.length === 3, "three uploads started side by side");
    await Bun.sleep(300);
    assert.equal(uploads.length, 3, "no more than three uploads run at once");
    await selectPane(paneB);
    const imageResponse = page.waitForResponse((response) => response.url().endsWith("/api/pane/image"));
    releaseImage();
    assert.equal((await imageResponse).status(), 200);
    await Bun.sleep(300);
    assert.deepEqual(uploads, [paneA, paneA, paneA], "leaving a pane cancels the uploads not yet started");
    assert.equal(await composer.inputValue(), "draft for B");
    console.log("PASS upload batch cannot cross panes");

    // Each path goes where the pick was made (here the start of an empty box) as its upload finishes,
    // in the order the files were picked, and what the user types there meanwhile goes after it.
    await page.unroute("**/api/pane/image");
    const held = new Map<string, () => void>();
    await page.route("**/api/pane/image", async (route) => {
      const name = route.request().postDataJSON().name as string;
      await new Promise<void>((resolve) => { held.set(name, resolve); releases.push(resolve); });
      await route.continue();
    });
    await composer.fill("");
    await page.locator('input[type="file"]').setInputFiles(["first", "second"].map((name) => ({ name: `${name}.txt`, mimeType: "text/plain", buffer: Buffer.from(name) })));
    await until(() => held.size === 2, "both uploads in flight at once");
    await composer.pressSequentially("hello");
    held.get("second.txt")!();
    await until(async () => /^@\S*second-\S* hello$/.test(await composer.inputValue()), "the second file's path went to the start");
    await composer.pressSequentially(" there");
    held.get("first.txt")!();
    await until(async () => /^@\S*first-\S* @\S*second-\S* hello there$/.test(await composer.inputValue()), "the first file's path went before the second's");
    assert.equal(await composer.evaluate((element: HTMLTextAreaElement) => element.selectionStart === element.value.length), true, "the caret stays after what was typed");
    console.log("PASS uploads run side by side and put their paths at the start in pick order, away from the caret");

    const pickFiles = (...names: string[]) => page.locator('input[type="file"]').setInputFiles(names.map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) })));
    const finish = async (name: string) => {
      const response = page.waitForResponse((response) => response.url().endsWith("/api/pane/image") && response.request().postDataJSON().name === name);
      held.get(name)!();
      assert.equal((await response).status(), 200);
    };
    held.clear();
    await composer.fill("");
    await pickFiles("third.txt", "fourth.txt");
    await pickFiles("fifth.txt", "sixth.txt");
    await until(() => held.size === 3, "three uploads in flight");
    await Bun.sleep(300);
    assert.equal(held.size, 3, "a second pick waits for the first pick's uploads");
    for (const name of ["third.txt", "fourth.txt", "fifth.txt"]) await finish(name);
    await until(() => held.has("sixth.txt"), "the queued upload starts once one finishes");
    await finish("sixth.txt");
    await until(async () => /^@\S*third-\S* @\S*fourth-\S* @\S*fifth-\S* @\S*sixth-\S* $/.test(await composer.inputValue()), "paths from both picks in pick order");
    held.clear();
    await composer.fill("");
    await pickFiles("seventh.txt");
    await until(() => held.has("seventh.txt"), "seventh upload in flight");
    await finish("seventh.txt");
    await pickFiles("eighth.txt");
    await until(() => held.has("eighth.txt"), "eighth upload in flight");
    await finish("eighth.txt");
    await until(async () => /^@\S*seventh-\S* @\S*eighth-\S* $/.test(await composer.inputValue()), "a later pick's path follows the earlier pick's path");
    console.log("PASS one upload limit spans picks, and later picks' paths follow earlier ones");

    held.clear();
    await composer.fill("");
    await composer.pressSequentially("/");
    await pickFiles("ninth.txt");
    await until(() => held.has("ninth.txt"), "ninth upload in flight");
    await finish("ninth.txt");
    await Bun.sleep(300);
    assert.equal(await composer.inputValue(), "/", "a lone slash is left to be typed on");
    await composer.pressSequentially("rev");
    assert.equal(await composer.inputValue(), "/rev", "the command keeps its letters together");
    await composer.pressSequentially(" ");
    await until(async () => /^\/rev @\S*ninth-\S* $/.test(await composer.inputValue()), "the path follows the finished command");
    assert.equal(await composer.evaluate((element: HTMLTextAreaElement) => element.selectionStart === element.value.length), true, "typing goes on after the path");
    held.clear();
    await composer.fill("");
    await composer.focus();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 });
    await pickFiles("tenth.txt");
    await until(() => held.has("tenth.txt"), "tenth upload in flight");
    await finish("tenth.txt");
    await Bun.sleep(300);
    assert.equal(await composer.inputValue(), "한", "an IME composition is left alone");
    await cdp.send("Input.insertText", { text: "한" });
    await until(async () => /^@\S*tenth-\S* 한$/.test(await composer.inputValue()), "the path arrives once the composition ends");
    await cdp.detach();
    // WebKit ends the composition before the input that commits a candidate other than the one shown
    held.clear();
    await composer.fill("");
    await composer.focus();
    const compose = (phase: "start" | "commit") => composer.evaluate((element: HTMLTextAreaElement, phase) => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.bind(element);
      if (phase === "start") {
        element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        setValue.call(element, "ㅎ");
        element.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true, data: "ㅎ", inputType: "insertCompositionText" }));
        return;
      }
      element.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "한" }));
      setValue.call(element, "한");
      element.dispatchEvent(new InputEvent("input", { bubbles: true, data: "한", inputType: "insertFromComposition" }));
    }, phase);
    await compose("start");
    await pickFiles("twelfth.txt");
    await until(() => held.has("twelfth.txt"), "twelfth upload in flight");
    await finish("twelfth.txt");
    await Bun.sleep(300);
    assert.equal(await composer.inputValue(), "ㅎ", "the shown candidate is left alone");
    await compose("commit");
    await until(async () => /^@\S*twelfth-\S* 한$/.test(await composer.inputValue()), "the path joins the committed candidate");
    held.clear();
    await composer.fill("");
    await page.evaluate(() => {
      class FakeSpeech {
        lang = ""; continuous = false; interimResults = false;
        onaudiostart: (() => void) | null = null; onresult: ((event: unknown) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null; onend: (() => void) | null = null;
        start() { (window as unknown as { fakeSpeech: FakeSpeech }).fakeSpeech = this; setTimeout(() => this.onaudiostart?.(), 0); }
        stop() { setTimeout(() => this.onend?.(), 0); }
        abort() { this.onend?.(); }
      }
      const speech = window as unknown as Record<string, unknown>;
      speech.realSpeech = { SpeechRecognition: speech.SpeechRecognition, webkitSpeechRecognition: speech.webkitSpeechRecognition };
      Object.assign(window, { SpeechRecognition: FakeSpeech, webkitSpeechRecognition: FakeSpeech });
    });
    await selectPane(paneA);
    await selectPane(paneB);
    await composer.pressSequentially("/");
    await pickFiles("thirteenth.txt");
    await until(() => held.has("thirteenth.txt"), "thirteenth upload in flight");
    await finish("thirteenth.txt");
    await Bun.sleep(300);
    assert.equal(await composer.inputValue(), "/", "the path waits on the lone slash");
    const mic = page.locator(".composer .voice-mic");
    await mic.focus();
    await page.keyboard.press("Enter");
    await until(() => page.evaluate(() => "fakeSpeech" in window), "dictation listening");
    await Bun.sleep(1200);
    await page.evaluate(() => (window as unknown as { fakeSpeech: { onresult: (event: unknown) => void } }).fakeSpeech.onresult({ results: { length: 1, 0: { isFinal: true, 0: { transcript: "review this" } } } }));
    await page.keyboard.press("Enter");
    await until(async () => /@\S*thirteenth-\S* /.test(await composer.inputValue()), "the path goes in once dictation ends the command");
    assert.match(await composer.inputValue(), /review this/);
    await page.evaluate(() => {
      const speech = window as unknown as Record<string, unknown>;
      Object.assign(window, speech.realSpeech as object);
      delete speech.realSpeech;
      delete speech.fakeSpeech;
    });
    await composer.fill("");
    await selectPane(paneA);
    await selectPane(paneB);
    held.clear();
    await composer.fill("hello");
    await composer.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(1, 4, "backward"));
    await pickFiles("eleventh.txt");
    await until(() => held.has("eleventh.txt"), "eleventh upload in flight");
    await finish("eleventh.txt");
    await until(async () => /^h @\S*eleventh-\S* ello$/.test(await composer.inputValue()), "the path went to the selection's start, where the pick was made");
    const selection = await composer.evaluate((element: HTMLTextAreaElement) => ({ text: element.value.slice(element.selectionStart, element.selectionEnd), direction: element.selectionDirection }));
    assert.deepEqual(selection, { text: "ell", direction: "backward" }, "the selection keeps its text and direction");
    // done with these files: Remove takes each one and its path out (clearing the box would only
    // detach them from the message, #3216)
    const tileRemove = page.locator(".composer-attachment button");
    while (await tileRemove.count() > 0) await tileRemove.first().click();
    await composer.fill("");
    console.log("PASS paths wait for a /command, typed or dictated, or an IME composition to finish, and selections keep their direction");

    const MAX_COMPOSER_CHARS = 20_000; // apps/web/src/lib/compose.ts; importing it would load the app's modules here
    const statusHint = page.locator(".composer-status-hint");
    const sendButton = page.getByRole("button", { name: "Send message", exact: true });
    // Set near-limit drafts directly without Playwright's beforeinput(insertText), which long-paste interception attaches as a file.
    const setDraft = (value: string) => composer.evaluate((element: HTMLTextAreaElement, text: string) => {
      element.focus();
      Reflect.set(HTMLTextAreaElement.prototype, "value", text, element);
      element.setSelectionRange(text.length, text.length);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
    held.clear();
    await setDraft("x".repeat(MAX_COMPOSER_CHARS - 201));
    assert.equal(await statusHint.count(), 0, "no count far from the limit");
    await setDraft("x".repeat(MAX_COMPOSER_CHARS - 5));
    await until(async () => (await statusHint.textContent())?.includes("5 characters left") === true, "the count near the limit");
    await pickFiles("fourteenth.txt");
    await until(() => held.has("fourteenth.txt"), "fourteenth upload in flight");
    await finish("fourteenth.txt");
    const roomless = page.locator(".composer-attachment.is-no-room");
    await roomless.waitFor();
    assert.equal(await roomless.locator(".composer-attachment-state svg").count(), 1, "the tile's badge is a glyph");
    assert.equal(await roomless.locator(".composer-attachment-state .visually-hidden").innerText(), "No room", "its words are for assistive tech");
    await until(async () => /20,000-character limit · \d+ over/.test(await statusHint.textContent() ?? ""), "the status line says the limit and how much over");
    const short = Number(/· (\d+) over/.exec(await statusHint.textContent() ?? "")![1]);
    assert.equal(await sendButton.isDisabled(), true, "Send waits for the path");
    assert.equal(await composer.inputValue(), "x".repeat(MAX_COMPOSER_CHARS - 5), "no part of the path went in");
    // shortened from its start: the place picked at the end stays at the end
    await composer.focus();
    await composer.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(0, 195));
    await page.keyboard.press("Backspace");
    await until(async () => /^x+ @\S*fourteenth-\S* $/.test(await composer.inputValue()), "the path goes in at the end, where it was picked, once there is room");
    assert.equal(short, / @\S+ $/.exec(await composer.inputValue())![0].length - 5, "the count was what the path needed");
    assert.equal(await roomless.count(), 0, "the chip is attached again");
    const mentionLength = / @\S+ $/.exec(await composer.inputValue())![0].length - "fourteenth.txt".length;
    const long = `fifteenth${"y".repeat(60)}.txt`;
    // done with it: Remove takes it and its path out, so the draft below holds no file whose path it erased (#3216)
    await page.getByRole("button", { name: "Remove fourteenth.txt", exact: true }).click();
    await setDraft("x".repeat(MAX_COMPOSER_CHARS - mentionLength - "sixteenth.txt".length - 20));
    await pickFiles(long, "sixteenth.txt");
    await until(() => held.has(long) && held.has("sixteenth.txt"), "fifteenth and sixteenth uploads in flight");
    await finish(long);
    await roomless.waitFor();
    await finish("sixteenth.txt");
    assert.equal(await roomless.locator(".composer-attachment-state svg").count(), 1, "the long path's tile shows the glyph");
    assert.equal(await sendButton.isDisabled(), true, "the short path waits behind the long one");
    assert.doesNotMatch(await composer.inputValue(), /sixteenth/u);
    await page.getByRole("button", { name: `Remove ${long}`, exact: true }).click();
    await until(async () => /^x+ @\S*sixteenth-\S* $/.test(await composer.inputValue()), "the short path goes in once the long one is removed");
    await until(async () => !(await sendButton.isDisabled()), "Send is back once every path is in");
    await composer.fill("");
    console.log("PASS a path that does not fit waits whole and says how much to cut, and the count shows only near the limit");

    // A placed path the user erased: its file is detached with it, nothing new is shown (no status
    // line), Send is not held, and an undo brings path and tile back (#3216).
    // It starts with no file in the box: the one above was left with its path cleared
    while (await tileRemove.count() > 0) await tileRemove.first().click();
    held.clear();
    await composer.fill("look at this");
    await composer.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(8, 8));
    await pickFiles("erased.txt");
    await until(() => held.has("erased.txt"), "erased upload in flight");
    await finish("erased.txt");
    await until(async () => /^look at @\S*erased-\S* this$/.test(await composer.inputValue()), "the path went where it was picked");
    await composer.focus();
    await composer.evaluate((element: HTMLTextAreaElement) => { const at = element.value.indexOf(".txt"); element.setSelectionRange(at, at + 1); });
    await page.keyboard.press("Backspace");
    await until(async () => await page.locator(".composer-attachment").count() === 0, "the file went with its path");
    assert.equal(await statusHint.count(), 0, "no status line for it");
    assert.equal(await sendButton.isDisabled(), false, "Send is not held");
    await page.keyboard.press("ControlOrMeta+z");
    await page.locator(".composer-attachment.is-ready").waitFor();
    assert.match(await composer.inputValue(), /^look at @\S*erased-\S* this$/u, "the undo brought the path back whole");
    assert.equal(await statusHint.count(), 0, "and the status line is clear again");
    await page.getByRole("button", { name: "Remove erased.txt", exact: true }).click();
    await composer.fill("");
    console.log("PASS a placed path the user erased: its file goes with it, nothing new is shown, Send is not held, and an undo brings both back");
    await page.unroute("**/api/pane/image");
    // watched, not routed: a routed request makes a round trip to this script, and 99 of them follow
    const limitedUploads: string[] = [];
    let uploadsAnswered = 0;
    const onUpload = (request: BrowserRequest) => { if (request.url().endsWith("/api/pane/image")) limitedUploads.push(request.postDataJSON().pane_id); };
    const onUploadAnswer = (response: BrowserResponse) => { if (response.url().endsWith("/api/pane/image")) uploadsAnswered += 1; };
    page.on("request", onUpload);
    page.on("response", onUploadAnswer);
    const ready = page.locator(".composer-attachment.is-ready");
    const readyBefore = await ready.count();
    await page.locator('input[type="file"]').setInputFiles(["a", "b", "c", "d", "e", "f"].map((name) => ({ name: `${name}.png`, mimeType: "image/png", buffer: png })));
    await until(async () => (await ready.count()) === readyBefore + 6, "six attachments uploaded");
    assert.deepEqual(limitedUploads, Array(6).fill(paneB), "every picked file is uploaded");
    assert.equal(await page.getByRole("alert").filter({ hasText: /the first \d+ of \d+ files/ }).count(), 0, "nothing was left out");
    limitedUploads.length = 0;
    // Paths let Chromium pick the real files. A buffer sends 32 MB through Playwright's injected
    // base64 decoder on the page before the app can reject it by size, timing out on a busy runner.
    const hugeFile = join(root, "huge.bin");
    writeFileSync(hugeFile, "");
    truncateSync(hugeFile, MAX_ATTACHMENT_BYTES + 1);
    const manyFiles = Array.from({ length: 100 }, (_, index) => {
      const path = join(root, `many-${index}.png`);
      writeFileSync(path, png);
      return path;
    });
    const answeredBefore = uploadsAnswered;
    await page.locator('input[type="file"]').setInputFiles([hugeFile, ...manyFiles]);
    // 99 real uploads, three at a time, each placing its path in the box: about 3 s on an idle
    // runner and over 20 s on a busy one. The bound is on the next answer, so an upload that stalls
    // fails here and a batch that is only slow does not
    for (let answered = uploadsAnswered; answered < answeredBefore + 99; answered = uploadsAnswered) {
      await until(() => uploadsAnswered > answered, `upload ${answered - answeredBefore + 1} of 99 answered`);
    }
    await until(async () => (await ready.count()) === readyBefore + 6 + 99, "the files within both limits uploaded");
    const note = page.getByRole("alert").filter({ hasText: "Too large to attach: huge.bin" });
    await note.waitFor();
    assert.match(await note.innerText(), /the first 100 of 101 files were taken/);
    assert.deepEqual(limitedUploads, Array(99).fill(paneB), "only the files within the limit are uploaded");
    page.off("request", onUpload);
    page.off("response", onUploadAnswer);
  }
}

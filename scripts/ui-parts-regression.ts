/**
 * The parts of scripts/ui-regression.ts other than its desktop flow's (`main`, `queue`, `uploads`): `terminal`, `ime`
 * and `access`, each run when its entry file (scripts/ui-terminal-regression.ts, ui-ime-regression.ts,
 * ui-access-regression.ts) sets UI_REGRESSION_PART.
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "../apps/host/index.ts";
import { workspaceCreate } from "../apps/host/herdr/client.ts";
import { checkTerminalAttach } from "./terminal-attach-regression.ts";
import { checkTerminalInput } from "./terminal-input-regression.ts";
import { checkSafariIme } from "./terminal-safari-ime-regression.ts";
import { checkIpadIme } from "./terminal-ipad-ime-regression.ts";
import { checkLinuxIme } from "./terminal-linux-ime-regression.ts";
import { checkTextareaDrafts } from "./textarea-draft-regression.ts";
import { checkHeldDraftPaneSwitch } from "./terminal-draft-regression.ts";
import { checkCommandBackspace } from "./terminal-command-backspace-regression.ts";
import { checkCtrlEnter } from "./terminal-ctrl-enter-regression.ts";
import { checkCommandArrows } from "./terminal-command-arrows-regression.ts";
import { checkRelayPanel } from "./relay-panel-regression.ts";
import { checkConnectDialogScroll } from "./connect-dialog-scroll-regression.ts";
import { openSettingsPage, openSettingsFolds } from "./settings-page.ts";
import { watchCsp, assertCspClean } from "./csp-violations.ts";
import { openLens } from "./header-lens.ts";
import { appContext } from "./app-context.ts";
import { runClientDir } from "./built-client.ts";
import type { UiShared, UiSetup } from "./ui-regression.ts";

export async function uiOtherPart(m: UiShared, s: UiSetup) {
  const { part, evidenceDirectory, watchBrowserEvidence, csp, errors, until, IME_ENTER, NO_SEND_WAIT_MS, root,
    releases, workspaces } = m;
  const { origin, paneA, paneB, browser } = s;
  if (part === "terminal") {
    await checkCommandBackspace(browser, origin, paneA);
    await checkCtrlEnter(browser, origin, paneA);
    await checkCommandArrows(browser, origin, paneA);
    await checkTerminalInput(browser, origin, paneA, paneB);
    await checkHeldDraftPaneSwitch(browser, origin, paneA, paneB);

    const touch = await appContext(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    // a Custom bar: it keeps the Input line switch both ways (Lean and Basic show it only while the line is on)
    await touch.addInitScript(() => { if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", JSON.stringify({ keyBarItems: [{ type: "key", key: "Escape" }] })); });
    const touchPage = await touch.newPage();
    const touchEvidence = evidenceDirectory ? await watchBrowserEvidence(touch, touchPage, "touch-terminal-input") : undefined;
    csp.push(await watchCsp(touchPage));
    touchPage.on("pageerror", (error) => errors.push(error.message));
    const touchSent: Array<Record<string, unknown>> = [];
    touchPage.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
      const message = JSON.parse(String(payload)) as Record<string, unknown>;
      if (message.type === "input" || message.type === "submit") touchSent.push(message);
    }));
    await touchPage.goto(`${origin}/?pane=${encodeURIComponent(paneB)}`);
    await touchPage.locator(".conn-live").waitFor();
    await openLens(touchPage, "terminal");
    await touchPage.locator("[data-direct-typing]").waitFor();
    assert.equal(await touchPage.locator(".terminal-input").count(), 0, "a phone starts in direct typing");
    assert.equal(await touchPage.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea") ?? false), false,
      "opening the terminal on a phone does not focus the grid, so the keyboard stays down until a tap");
    const lineKey = touchPage.getByRole("button", { name: "Input line", exact: true });
    assert.equal(await lineKey.getAttribute("aria-pressed"), "false", "direct typing leaves the input-line key unlit");
    await lineKey.click();
    const line = touchPage.getByRole("textbox", { name: "Terminal input line", exact: true });
    await line.waitFor();
    assert.equal(await lineKey.getAttribute("aria-pressed"), "true", "the shown input line lights its key");
    assert.equal(await touchPage.locator(".xterm-helper-textarea").getAttribute("inputmode"), "none");
    await line.fill("printf 'line-ok\\n'");
    await line.press("Enter");
    await until(() => touchSent.some((message) => message.type === "submit" && message.typed === true), "input line submit");
    const submitted = touchSent.find((message) => message.type === "submit")!;
    assert.equal(submitted.pane_id, paneB);
    assert.equal(submitted.text, "printf 'line-ok\\n'");
    await until(async () => (await line.inputValue()) === "", "input line cleared after send");
    await line.fill("echo 한글");
    const imeSent = touchSent.length;
    await line.dispatchEvent("keydown", IME_ENTER);
    await touchPage.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: an IME Enter may send nothing
    assert.equal(touchSent.length, imeSent);
    assert.equal(await line.inputValue(), "echo 한글");
    await line.dispatchEvent("compositionstart", { data: "" });
    const beforeComposeSend = touchSent.length;
    await touchPage.getByRole("button", { name: "Send to the terminal", exact: true }).click();
    await touchPage.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: the Send button may send nothing mid-composition
    assert.equal(touchSent.length, beforeComposeSend, "button cannot submit an unfinished composition");
    await line.dispatchEvent("compositionend", { data: "한글" });
    await line.fill("");
    const enters = touchSent.length;
    await touchPage.getByRole("button", { name: "Press Enter in the terminal", exact: true }).click();
    await until(() => touchSent.length > enters && touchSent.at(-1)?.type === "input" && touchSent.at(-1)?.text === "\r", "enter from the empty line");
    await line.fill("unsent 한글 😀");
    await touchPage.getByRole("button", { name: "Input line", exact: true }).click();
    assert.equal(await touchPage.locator(".terminal-input").count(), 0);
    assert.equal(await touchPage.locator(".xterm-helper-textarea").getAttribute("inputmode"), null);
    await touchPage.getByRole("button", { name: "Input line", exact: true }).click();
    await line.waitFor();
    assert.equal(await line.inputValue(), "unsent 한글 😀", "mode switches preserve the unsent line");
    await touchPage.reload();
    await line.waitFor();
    assert.equal(await line.inputValue(), "unsent 한글 😀", "reload preserves the unsent line");
    await line.fill("");
    // the key bar's Paste: into the input line while it is open, straight into the terminal once it is put away
    const pasteKey = touchPage.locator('.key-bar [data-key="paste"]');
    await touchPage.evaluate(() => { Object.assign(navigator.clipboard, { read: undefined, readText: () => Promise.resolve("echo keybar-line-paste") }); });
    await pasteKey.tap();
    await until(async () => (await line.inputValue()) === "echo keybar-line-paste", "the key bar's Paste fills the open input line");
    await line.fill("");
    await lineKey.click();
    await touchPage.locator(".terminal-input").waitFor({ state: "detached" });
    const beforeGridPaste = touchSent.length;
    await touchPage.evaluate(() => { Object.assign(navigator.clipboard, { readText: () => Promise.resolve("keybar-grid-paste") }); });
    await pasteKey.tap();
    await until(() => touchSent.slice(beforeGridPaste).some((message) => message.type === "input"), "the key bar's Paste reaches the terminal with the input line put away");
    const gridPaste = touchSent.slice(beforeGridPaste);
    assert.deepEqual(gridPaste.map((message) => [message.type, message.pane_id]), [["input", paneB]], "one input frame, for this pane, and no submit");
    assert.ok(["keybar-grid-paste", "\u001b[200~keybar-grid-paste\u001b[201~"].includes(String(gridPaste[0]!.text)), "the clipboard pasted once, bracketed when the program asked for it");
    assert.equal(await touchPage.locator(".terminal-input").count(), 0, "the paste leaves the input line put away");
    // the pasted word waits on the shell's prompt: Ctrl+U clears it for the checks after this one
    await touchPage.locator(".pane-frame.is-current .xterm-helper-textarea").press("Control+U");
    await until(() => touchSent.at(-1)?.type === "input" && touchSent.at(-1)?.text === "\u0015", "Ctrl+U clears the prompt");
    await lineKey.click();
    await line.waitFor();
    assert.equal(await touchPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(errors.length, 0, errors.join("\n"));
    assertCspClean(csp, "touch terminal input loads with no CSP violation");
    if (process.env.UI_EVIDENCE_DIR) {
      mkdirSync(process.env.UI_EVIDENCE_DIR, { recursive: true });
      await touchPage.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "terminal-input-mobile.png") });
    }
    if (touchEvidence) await touchEvidence.finish();
    await touch.close();
    console.log("PASS touch terminal input line sends whole lines, Enter alone, and yields to direct typing");
    await checkTerminalAttach(browser, origin, paneB);
  }

  if (part === "ime") {
    await checkTextareaDrafts(browser, origin, paneA, paneB);
    await checkSafariIme(browser, origin, paneA, paneB);
    await checkIpadIme(browser, origin, paneA, paneB);
    await checkLinuxIme(browser, origin, paneA);
  }

  if (part === "access") {
    const secured = createServer({ distDir: runClientDir(), port: 0, hostname: "127.0.0.1", token: "browser-test-token", stateDir: join(root, "secured"), tailscaleOwner: null, tailnetPcs: { readStatus: async () => null }, sshCandidates: { sshDir: join(root, "no-ssh"), readStatus: async () => null } });
    releases.push(() => secured.stop());
    const securedOrigin = `http://127.0.0.1:${secured.port}`;
    const securedContext = await appContext(browser, { viewport: { width: 1280, height: 800 } });
    const securedWorkspace = await workspaceCreate({ cwd: root, label: "ovis-test-browser-signout" });
    workspaces.push(securedWorkspace.workspace.workspace_id);
    const securedPage = await securedContext.newPage();
    const securedEvidence = await watchBrowserEvidence(securedContext, securedPage, "token-gate-signout");
    csp.push(await watchCsp(securedPage));
    await securedContext.request.post(`${securedOrigin}/api/auth`, { data: { token: "browser-test-token" } });
    await securedPage.goto(`${securedOrigin}/?pane=${encodeURIComponent(securedWorkspace.root_pane.pane_id)}`);
    const securedHeaderButton = securedPage.locator(".header-side").getByRole("button", { name: "New workspace", exact: true });
    await securedHeaderButton.waitFor();
    assert.equal(await securedPage.getByRole("button", { name: "Command palette", exact: true }).isVisible(), false, "the + takes the glass's place in the logo row");
    assert.equal(await securedPage.getByRole("button", { name: "Sign out", exact: true }).count(), 0, "sign out is not in the header");
    await securedPage.keyboard.press("ControlOrMeta+Shift+K");
    await securedPage.getByRole("dialog", { name: "Command palette", exact: true }).waitFor();
    assert.equal(await securedPage.getByRole("option", { name: "Sign out", exact: true }).count(), 0, "the palette cannot bypass confirmation");
    await securedHeaderButton.focus();
    await securedPage.keyboard.press("Escape");
    await securedPage.getByRole("dialog", { name: "Command palette", exact: true }).waitFor({ state: "hidden" });
    await securedPage.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(securedPage, "PCs & devices");
    await openSettingsFolds(securedPage);
    const settingsSignOut = securedPage.getByRole("dialog", { name: "Settings", exact: true }).getByRole("button", { name: "Sign out of this PC", exact: true });
    const signOutConfirm = securedPage.getByRole("alertdialog", { name: "Sign out of this browser?", exact: true });
    await settingsSignOut.click();
    await signOutConfirm.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal((await securedContext.request.get(`${securedOrigin}/api/session`)).status(), 200, "cancel keeps the session");
    await settingsSignOut.click();
    // Fail only the sign-out request: health must still see the real authenticated cookie.
    await securedPage.route("**/api/auth", (route) => route.request().method() === "DELETE"
      ? route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Sign-out test failure" } } })
      : route.continue());
    await signOutConfirm.getByRole("button", { name: "Sign out", exact: true }).click();
    await signOutConfirm.getByRole("alert").waitFor();
    assert.equal(await signOutConfirm.getByRole("button", { name: "Cancel", exact: true }).isEnabled(), true);
    assert.equal(await signOutConfirm.getByRole("button", { name: "Sign out", exact: true }).isEnabled(), true);
    assert.equal((await securedContext.request.get(`${securedOrigin}/api/session`)).status(), 200, "failed sign out keeps the session");
    await securedPage.unroute("**/api/auth");
    await signOutConfirm.getByRole("button", { name: "Sign out", exact: true }).click();
    await securedPage.getByTestId("token-gate").waitFor();
    assert.equal((await securedContext.request.get(`${securedOrigin}/api/session`)).status(), 401);
    const pairing = await securedContext.request.post(`${securedOrigin}/api/devices/pair/start`, { headers: { authorization: "Bearer browser-test-token", "x-herdr-machine": "1" } });
    const { code } = await pairing.json();
    await securedContext.request.post(`${securedOrigin}/api/devices/pair`, { data: { code, label: "Browser test device" } });
    await securedPage.setViewportSize({ width: 390, height: 844 });
    await securedPage.reload();
    await securedPage.locator(".app-header.is-zoned").waitFor();
    await securedPage.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(securedPage, "PCs & devices");
    await settingsSignOut.click();
    await signOutConfirm.getByRole("button", { name: "Sign out", exact: true }).click();
    await securedPage.getByTestId("token-gate").waitFor();
    assert.equal((await securedContext.request.get(`${securedOrigin}/api/session`)).status(), 401);
    if (securedEvidence) await securedEvidence.finish();
    await securedContext.close();
    assertCspClean(csp, "the token gate loads with no CSP violation");
    console.log("PASS Settings sign out: cancel preserves access, failure permits retry, token and paired-device sign out return to the access gate");

    await checkRelayPanel(browser);
    await checkConnectDialogScroll(browser);
  }
}

import "./test-herdr.ts";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { createServer } from "../apps/host/index.ts";
import { herdrRpc, workspaceCreate, workspaceClose } from "../apps/host/herdr/client.ts";
import { UsageService } from "../apps/host/services/usage/usage.ts";
import { systemUsageContext } from "../apps/host/services/usage/usage-system.ts";
import { checkPushSettings } from "./push-settings-regression.ts";
import { checkWakeLock } from "./wake-lock-regression.ts";
import { checkSecretInput } from "./secret-input-regression.ts";
import { checkTerminalCopy } from "./terminal-copy-regression.ts";
import { checkTerminalCopyOff } from "./terminal-copy-off-regression.ts";
import { checkPaneFind } from "./pane-find-regression.ts";
import { checkUsageMeters, checkUsagePopoverKeepsKeyboard, checkUsageSignInAgain } from "./usage-regression.ts";
import { checkNotificationStartup } from "./notification-startup-regression.ts";
import { checkNotificationView } from "./notification-view-regression.ts";
import { checkMobileViewport } from "./mobile-viewport-regression.ts";
import { checkTerminalPinch } from "./terminal-pinch-regression.ts";
import { checkKeyBarKeepsKeyboardDown } from "./keybar-focus-regression.ts";
import { checkMobileTabs } from "./mobile-tabs-regression.ts";
import { checkHeaderLensSwitch } from "./header-lens-switch-regression.ts";
import { checkTerminalComposition } from "./terminal-composition-regression.ts";
import { checkTabMenu } from "./tab-menu-regression.ts";
import { checkNewTabTypeAhead } from "./newtab-typeahead-regression.ts";
import { checkDefaultView } from "./default-view-regression.ts";
import { checkSettingSurvivesReload } from "./settings-unload-regression.ts";
import { checkSettingsAcrossTabs } from "./settings-tabs-regression.ts";
import { checkTerminalInputSpacing } from "./terminal-input-spacing-regression.ts";
import { checkComposerReconnect } from "./composer-reconnect-regression.ts";
import { checkDroplet } from "./droplet-regression.ts";
import { checkTerminalKeyboardSuggestions } from "./terminal-keyboard-suggestions-regression.ts";
import { checkSplitView } from "./split-view-regression.ts";
import { checkTakeOver } from "./take-over-regression.ts";
import { checkTabOverflow } from "./tab-overflow-regression.ts";
import { checkTabWorkspaceDrag } from "./tab-workspace-drag-regression.ts";
import { checkAlertSound } from "./alert-sound-regression.ts";
import { checkBackgroundTabKeepsTerminalSize, checkChatKeepsTerminalSize, checkFocusedWindowReclaimsTerminalSize, checkPaneSwitchKeepsTerminalSize } from "./chat-size-regression.ts";
import { checkUpdateNotice } from "./update-notice-regression.ts";
import { checkTelemetrySettings } from "./telemetry-regression.ts";
import { chromePath } from "./chrome-path.ts";
import { runClientDir } from "./built-client.ts";
import type { UiContextGroup } from "./ui-contexts-run.ts";
process.env["OVIS_MACHINE_EVENTS_WS"] = "0";

async function timed(name: string, check: () => Promise<void>): Promise<void> {
  const started = performance.now();
  let checkFailed = false;
  try {
    await check();
  } catch (error) {
    checkFailed = true;
    throw error;
  } finally {
    try {
      console.log(`TIMING ${name} seconds=${((performance.now() - started) / 1000).toFixed(3)}`);
    } catch (error) {
      if (!checkFailed) throw error;
    }
  }
}

function isWorkspaceMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "workspace_not_found";
}

export async function runUiContextChecks(group: UiContextGroup): Promise<void> {
  const tempBase = existsSync("/tmp") ? "/tmp" : tmpdir();
  const root = realpathSync(mkdtempSync(join(tempBase, "hwc-")));
  const workspaces: string[] = [];
  const cleanupErrors: unknown[] = [];
  let server: ReturnType<typeof createServer> | undefined;
  let browser: Browser | undefined;
  let failed = false;
  let failure: unknown;

  try {
    const cwdA = join(root, "a");
    const cwdB = join(root, "b");
    mkdirSync(cwdA);
    mkdirSync(cwdB);
    const createdA = await workspaceCreate({ cwd: cwdA, label: "ovis-contexts-a" });
    workspaces.push(createdA.workspace.workspace_id);
    const createdB = await workspaceCreate({ cwd: cwdB, label: "ovis-contexts-b" });
    workspaces.push(createdB.workspace.workspace_id);
    const paneA = createdA.root_pane.pane_id;
    const paneB = createdB.root_pane.pane_id;
    await herdrRpc("pane.report_agent", { pane_id: paneB, source: "manual", agent: "codex", state: "idle" });

    server = createServer({ port: 0, hostname: "127.0.0.1", token: "", stateDir: root, distDir: runClientDir(), usage: new UsageService({ ...systemUsageContext(), home: root, env: {} }, []), herdrConfigPath: join(root, "no-herdr-config.toml") });
    const origin = `http://127.0.0.1:${server.port}`;
    browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
      args: ["--no-sandbox", "--accept-lang=en-US"],
    });

    const checks: readonly (readonly [UiContextGroup, string, () => Promise<void>])[] = [
      ["split", "checkSplitView", () => checkSplitView(browser!, origin)],
      ["layout", "checkBackgroundTabKeepsTerminalSize", () => checkBackgroundTabKeepsTerminalSize(browser!, origin)],
      ["settings", "checkPushSettings", () => checkPushSettings(browser!, origin)],
      ["settings", "checkWakeLock", () => checkWakeLock(browser!, origin, paneA)],
      ["settings", "checkSecretInput", () => checkSecretInput(browser!, origin)],
      ["terminal", "checkTerminalCopy", () => checkTerminalCopy(browser!, origin)],
      ["terminal", "checkTerminalCopyOff", () => checkTerminalCopyOff(browser!)],
      ["terminal", "checkPaneFind", () => checkPaneFind(browser!, origin)],
      ["usage", "checkUsageMeters", () => checkUsageMeters(browser!, origin)],
      ["usage", "checkUsageSignInAgain", () => checkUsageSignInAgain(browser!, origin)],
      ["usage", "checkUsagePopoverKeepsKeyboard", () => checkUsagePopoverKeepsKeyboard(browser!, origin)],
      ["settings", "checkNotificationStartup", () => checkNotificationStartup(browser!, origin, paneA, paneB)],
      ["settings", "checkNotificationView", () => checkNotificationView(browser!, origin)],
      ["mobile", "checkMobileViewport", () => checkMobileViewport(browser!, origin, paneB)],
      ["terminal", "checkTerminalPinch", () => checkTerminalPinch(browser!, origin, paneB)],
      ["mobile", "checkKeyBarKeepsKeyboardDown", () => checkKeyBarKeepsKeyboardDown(browser!, origin)],
      ["mobile", "checkMobileTabs", () => checkMobileTabs(browser!, origin)],
      ["terminal", "checkHeaderLensSwitch", () => checkHeaderLensSwitch(browser!, origin)],
      ["typing", "checkTerminalComposition", () => checkTerminalComposition(browser!, origin)],
      ["tabs", "checkTabMenu", () => checkTabMenu(browser!, origin)],
      ["typing", "checkNewTabTypeAhead", () => checkNewTabTypeAhead(browser!, origin)],
      ["settings", "checkDefaultView", () => checkDefaultView(browser!, origin)],
      ["settings", "checkSettingSurvivesReload", () => checkSettingSurvivesReload(browser!, origin)],
      ["settings", "checkSettingsAcrossTabs", () => checkSettingsAcrossTabs(browser!, origin)],
      ["typing", "checkTerminalInputSpacing", () => checkTerminalInputSpacing(browser!, origin)],
      ["alerts", "checkComposerReconnect", () => checkComposerReconnect(browser!, origin, paneB)],
      ["alerts", "checkDroplet", () => checkDroplet(browser!, origin)],
      ["typing", "checkTerminalKeyboardSuggestions", () => checkTerminalKeyboardSuggestions(browser!, origin)],
      ["typing", "checkTakeOver", () => checkTakeOver(browser!, origin)],
      ["mobile", "checkTabOverflow", () => checkTabOverflow(browser!, origin)],
      ["tabs", "checkTabWorkspaceDrag", () => checkTabWorkspaceDrag(browser!, origin)],
      ["alerts", "checkAlertSound", () => checkAlertSound(browser!, origin)],
      ["sizes", "checkChatKeepsTerminalSize", () => checkChatKeepsTerminalSize(browser!, origin)],
      ["sizes", "checkPaneSwitchKeepsTerminalSize", () => checkPaneSwitchKeepsTerminalSize(browser!, origin)],
      ["sizes", "checkFocusedWindowReclaimsTerminalSize", () => checkFocusedWindowReclaimsTerminalSize(browser!, origin)],
      ["updates", "checkUpdateNotice", () => checkUpdateNotice(browser!, origin)],
      ["updates", "checkTelemetrySettings", () => checkTelemetrySettings(browser!)],
    ];
    for (const [inGroup, name, check] of checks) {
      if (inGroup === group) await timed(name, check);
    }
  } catch (error) {
    failed = true;
    failure = error;
  }

  if (browser) {
    try { await browser.close(); } catch (error) { cleanupErrors.push(error); }
  }
  if (server) {
    try { await server.stop(); } catch (error) { cleanupErrors.push(error); }
  }
  for (const workspace of workspaces) {
    try { await workspaceClose(workspace); } catch (error) { if (!isWorkspaceMissing(error)) cleanupErrors.push(error); }
  }
  try { rmSync(root, { recursive: true, force: true }); } catch (error) { cleanupErrors.push(error); }

  if (failed) {
    if (cleanupErrors.length) console.error(new AggregateError(cleanupErrors, "UI context fixture cleanup failed after the check failed"));
    throw failure;
  }
  if (cleanupErrors.length) throw new AggregateError(cleanupErrors, "UI context fixture cleanup failed");
}

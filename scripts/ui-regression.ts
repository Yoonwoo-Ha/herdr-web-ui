import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { chromium } from "playwright-core";
import type { BrowserContext, Page } from "playwright-core";
import { createServer } from "../apps/host/index.ts";
import { herdrRpc, sessionSnapshot, workspaceCreate, workspaceClose } from "../apps/host/herdr/client.ts";
import type { SessionSnapshot } from "../packages/protocol/protocol.ts";
import type { Machine } from "../packages/protocol/machines.ts";
import type { PluginActionsResponse } from "../packages/protocol/plugins.ts";
import { offeredPluginActions } from "../apps/web/src/lib/paletteSearch.ts";
import { rosterRead, rosterStream, routeDrained } from "./drained-route.ts";
import { traceRosterRow } from "./roster-read-trace.ts";
import { rewriteMachinesFrames } from "./machines-frame-rewrite.ts";
import { checkTerminalFileInput } from "./terminal-file-input-regression.ts";
import { checkPaletteKeys } from "./palette-keys-regression.ts";
import { checkFollowHerdrFocus } from "./follow-focus-regression.ts";
import { checkClosedPaneKeyboard } from "./closed-pane-keyboard-regression.ts";
import { UsageService } from "../apps/host/services/usage/usage.ts";
import { systemUsageContext } from "../apps/host/services/usage/usage-system.ts";
import { watchCsp, assertCspClean } from "./csp-violations.ts";
import type { CspWatch } from "./csp-violations.ts";
import { browserEvidencePage, browserEvidenceTracing, startBrowserEvidence } from "./browser-evidence.ts";
import type { BrowserEvidenceSession } from "./browser-evidence.ts";
import { chromePath } from "./chrome-path.ts";
import { appContext } from "./app-context.ts";
import { uiComposerStart, uiComposerQueue, uiComposerFiles, startPi } from "./ui-composer-regression.ts";
import { uiOtherPart } from "./ui-parts-regression.ts";
import { uiWorkspacesFlow, uiStartupPromptFlow, uiSuggestionFlow, uiPhonesFlow } from "./ui-workspaces-regression.ts";
import { ensureBuiltClient, runClientDir } from "./built-client.ts";

const workspaces: string[] = [];
const worktreeWorkspaces: string[] = [];
let repo: string | null = null;
const releases: Array<() => void | Promise<void>> = [];
const errors: string[] = [];
const csp: CspWatch[] = [];
let server: ReturnType<typeof createServer> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const evidenceSessions: BrowserEvidenceSession[] = [];
const evidenceDirectory = process.env.CHECK_BROWSER_EVIDENCE_DIR;
const evidenceTrace = process.env.CHECK_BROWSER_EVIDENCE_TRACE === "1";
/**
 * The part of the script that runs, so the lane runs the parts side by side and none outlasts the rest by much (about
 * a minute each), each from its own server and browser. The desktop page's stateful flow is three parts, each on a
 * desktop page of its own that starts with the panes as the parts before it leave them: `main` (this file: the palette,
 * the sidebar's status, the terminal's first input, Settings and alerts, then the startup prompt), `queue`
 * (scripts/ui-queue-regression.ts: the pending protocol, the held queue, quick replies, Claude's suggestion and the
 * split drag) and `uploads` (scripts/ui-uploads-regression.ts: drafts, uploads and their paths, workspaces, worktrees
 * and tabs, the phone pages and a pane's close). The others are `terminal` (scripts/ui-terminal-regression.ts: the
 * terminal's keys, input line, held drafts and attach), `ime` (scripts/ui-ime-regression.ts: the Safari, iPad and Linux
 * IME replays) and `access` (scripts/ui-access-regression.ts: sign out on a server with a token, and the relay panel).
 * This file run itself is always `main`, on the session the environment names (the lane's), so an inherited
 * UI_REGRESSION_PART cannot skip the main flow; each other part's entry file sets it and imports this one on a herdr
 * session of its own (scripts/own-herdr.ts), so two parts side by side in the lane share no session, workspace label
 * or socket.
 */
const part = import.meta.main ? "main" : process.env["UI_REGRESSION_PART"] ?? "";
if (!["main", "queue", "uploads", "terminal", "ime", "access"].includes(part)) throw new Error(`UI_REGRESSION_PART is queue, uploads, terminal, ime or access when a part's entry file imports this script, not "${part}"`);
await ensureBuiltClient("ui-regression");
// made once the client is ready, so a build that fails leaves no folder of the run's
const root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-ui-")));
const { TEST_SESSION } = await import("./test-herdr.ts"); // a herdr session of its own: nothing shows in the user's
console.log(`ui-regression part ${part}: herdr session ${TEST_SESSION}, socket ${process.env["HERDR_SOCKET"]}`);
async function watchBrowserEvidence(context: BrowserContext, page: Page, scenario: string): Promise<BrowserEvidenceSession | undefined> {
  if (!evidenceDirectory) return undefined;
  const evidence = await startBrowserEvidence({
    page: browserEvidencePage(page),
    tracing: browserEvidenceTracing(context),
    directory: evidenceDirectory,
    script: "ui-regression",
    scenario,
    trace: evidenceTrace,
  });
  evidenceSessions.push(evidence);
  return evidence;
}
/** WebKit's IME commit: an Enter keydown after compositionend, isComposing false, key code 229 */
const IME_ENTER = { key: "Enter", code: "Enter", keyCode: 229, which: 229, bubbles: true, cancelable: true };
const NO_SEND_WAIT_MS = 400;

async function until(check: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await Bun.sleep(50);
  }
}

/** What the parts in files of their own read of this file's state: `repo` as it is when read (a part sets it). */
const shared = { until, evidenceDirectory, watchBrowserEvidence, csp, root, workspaces, NO_SEND_WAIT_MS, IME_ENTER,
  releases, worktreeWorkspaces, errors, part,
  get repo() { return repo; },
  set repo(value: typeof repo) { repo = value; },
};
export type UiShared = typeof shared;

/** The two workspaces, the server and the browser every part starts from. */
async function uiSetup() {
  const panes: string[] = [];
  for (const suffix of ["a", "b"]) {
    const cwd = join(root, suffix);
    mkdirSync(cwd);
    const result = await workspaceCreate({ cwd, label: `ovis-test-browser-${suffix}` });
    workspaces.push(result.workspace.workspace_id);
    panes.push(result.root_pane.pane_id);
  }
  const [paneA, paneB] = panes as [string, string];
  // no provider is asked with the test machine's own sign-ins
  server = createServer({ distDir: runClientDir(), port: 0, hostname: "127.0.0.1", token: "", stateDir: join(root, "push"), usage: new UsageService({ ...systemUsageContext(), home: root, env: {} }, []), tailnetPcs: { readStatus: async () => null }, sshCandidates: { sshDir: join(root, "no-ssh"), readStatus: async () => null } });
  const origin = `http://127.0.0.1:${server.port}`;
  browser = await chromium.launch({
    executablePath: chromePath(),
    // English whatever the machine's own languages are (macOS Chrome takes them from the system)
    headless: true, args: ["--no-sandbox", "--accept-lang=en-US"],
  });
  // the launched browser itself, which the parts read: `browser` above stays possibly undefined for the cleanup
  return { panes, origin, paneA, paneB, browser };
}
export type UiSetup = Awaited<ReturnType<typeof uiSetup>>;

/**
 * The desktop page the `main`, `queue` and `uploads` parts each start from: its settings, a socket proxy that can hold
 * the server's frames back (installed before the first load), and what the page sends and paints.
 */
async function uiDesktopPage(s: UiSetup) {
  const { panes, origin, paneA, browser } = s;
  // the main part's statements as they stood in its block below
  {
    const context = await appContext(browser, { viewport: { width: 1280, height: 800 } });
    await context.addInitScript((ids) => {
      // The pending-input cases exercise automatic queue delivery, and the dictation cases the mic, both opt-in.
      if (!localStorage.getItem("ovis:settings")) localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", autoSendQueued: true, voiceInput: "auto" }));
      for (const id of ids) localStorage.setItem(`ovis:view:${id}`, "chat");
    }, panes);
    await context.addInitScript(rewriteMachinesFrames);

    const page = await context.newPage();
    const pageEvidence = evidenceDirectory ? await watchBrowserEvidence(context, page, "main-app") : undefined;
    const workspaceGroup = (workspaceId: string) => page.locator(`.workspace-group[data-workspace="${workspaceId}"]`);
    const workspaceHeader = (workspaceId: string) => workspaceGroup(workspaceId).locator(":scope > .workspace-header");
    const agentRow = (paneId: string) => page.locator(`.agents-sidebar .agent-item[data-machine="local"][data-pane="${paneId}"]`);
    // the header under test is the app's own (apps/host/routes/static.ts), so this is where a broken
    // directive shows up: every page below loads through this same server
    csp.push(await watchCsp(page));
    let holdSubmitResult = false;
    let releaseSubmitResult: (() => void) | null = null;
    let holdSnapshot = false;
    let releaseFeatures: (() => void) | null = null;
    let releaseSnapshot: (() => void) | null = null;
    const routed: Array<{ close: () => Promise<void> }> = [];
    const heldReceipts: string[] = [];
    await page.routeWebSocket(/\/ws(?:\?|$)/, (socket) => {
      routed.push(socket);
      const upstream = socket.connectToServer();
      upstream.onMessage((raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === "pending-messages" && Array.isArray(message.held)) heldReceipts.push(...message.held);
        if (holdSnapshot && message.type === "features") {
          const release = () => { socket.send(raw); releaseFeatures = null; };
          releaseFeatures = release;
          releases.push(release);
        } else if (holdSnapshot && message.type === "snapshot") {
          holdSnapshot = false;
          const release = () => { socket.send(raw); releaseSnapshot = null; };
          releaseSnapshot = release;
          releases.push(release);
        } else if (holdSubmitResult && message.type === "submit-result") {
          holdSubmitResult = false;
          const release = () => { socket.send(raw); releaseSubmitResult = null; };
          releaseSubmitResult = release;
          releases.push(release);
        } else socket.send(raw);
      });
    });
    page.setDefaultTimeout(10_000);
    page.on("pageerror", (error) => errors.push(error.message));
    const painted = new Set<string>();
    const paneFrames: Array<{ type: "attach" | "detach" | "pty-data"; pane_id: string }> = [];
    const sockets: import("playwright-core").WebSocket[] = [];
    const inputs: Array<{ type: "input" | "submit"; pane_id: string; text: string; delivery?: "immediate" | "queue" | "hold"; stop?: true }> = [];
    const pendingActions: Array<{ pane_id: string; pending_id: string; action: string }> = [];
    const inputStates = new Map<string, { ready: boolean; at: number; socket: import("playwright-core").WebSocket }>();
    const pendingReady = (pane: string) => until(() => {
      const state = inputStates.get(pane);
      return state?.ready === true && state.socket === sockets.at(-1) && !state.socket.isClosed() && Date.now() - state.at >= 500;
    }, `stable pending attachment of ${pane}`);
    page.on("websocket", (socket) => {
      sockets.push(socket);
      socket.on("framereceived", ({ payload }) => {
        const message = JSON.parse(String(payload));
        if (message.type === "pty-data") {
          painted.add(message.pane_id);
          paneFrames.push({ type: "pty-data", pane_id: message.pane_id });
        }
        if (message.type === "input-ready") inputStates.set(message.pane_id, { ready: message.ready !== false, at: Date.now(), socket });
      });
      socket.on("framesent", ({ payload }) => {
        const { id: _receipt, ...message } = JSON.parse(String(payload));
        if (message.type === "input" || message.type === "submit") inputs.push(message);
        if (message.type === "pending-action") pendingActions.push(message);
        if (message.type === "attach" || message.type === "detach") {
          inputStates.set(message.pane_id, { ready: false, at: Date.now(), socket });
          paneFrames.push({ type: message.type, pane_id: message.pane_id });
        }
      });
    });
    await page.goto(`${origin}/?pane=${encodeURIComponent(paneA)}`);
    await page.locator(".conn-live").waitFor();
    await until(() => painted.has(paneA), "owned pane paint");
    const composer = page.getByRole("textbox", { name: "Message", exact: true });
    await composer.waitFor();
    const planSteps = [
      { id: "1", label: "Read the code", active: null, status: "completed", blocked_by: [], owner: null, started_at: "2026-10-07T00:00:00.000Z", ended_at: "2026-10-07T00:04:00.000Z" },
      { id: "2", label: "Write the parser", active: "Writing the parser", status: "in_progress", blocked_by: ["1"], owner: null, started_at: "2026-10-07T00:04:00.000Z", ended_at: null },
      { id: "3", label: "Write the panel", active: null, status: "pending", blocked_by: ["1"], owner: null, started_at: null, ended_at: null },
      { id: "4", label: "Ship it", active: null, status: "pending", blocked_by: ["2", "3"], owner: null, started_at: null, ended_at: null },
    ];
    type Roster = { machines: { snapshot?: { panes: { pane_id: string }[] } }[] };
    const withPlan = (body: Roster): Roster => {
      for (const machine of body.machines) for (const pane of machine.snapshot?.panes ?? []) if (pane.pane_id === paneA) Object.assign(pane, { plan: { done: 1, total: 4, current: "Writing the parser" } });
      return body;
    };
    const planned = async (target: typeof page, { events = false } = {}): Promise<() => Promise<void>> => {
      const unrouteMachines = await routeDrained(target, rosterRead, async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: withPlan(await response.json() as Roster) });
      });
      if (events) {
        await target.route(rosterStream, async (route) => {
          const response = await route.fetch({ url: `${origin}/api/machines` });
          const roster = withPlan(await response.json() as Roster);
          await route.fulfill({ status: 200, contentType: "text/event-stream", body: `retry: 3600000\ndata: ${JSON.stringify({ type: "machines", machines: roster.machines })}\n\n` });
        });
      }
      await target.route(`**/api/pane/plan?pane_id=${encodeURIComponent(paneA)}`, (route) => route.fulfill({ json: { plan: { steps: planSteps }, server_time: new Date().toISOString() } }));
      return unrouteMachines;
    };
    const setPageHidden = (hidden: boolean) => page.evaluate((hidden) => {
      if (hidden) Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      else delete (document as unknown as Record<string, unknown>).visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
      return new Promise<void>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(null);
      });
    }, hidden);
    const selectPane = async (paneId: string) => {
      await page.locator(`.pane-select[title^="${paneId} —"]`).click();
      await page.locator(`.pane-frame[data-layout-pane="${paneId}"]`).getByRole("log").waitFor();
    };
    return { composer, page, context, pendingReady, inputs, pendingActions, sockets, routed, heldReceipts,
       workspaceHeader, agentRow, painted, workspaceGroup, planned, pageEvidence, paneFrames, inputStates, setPageHidden, selectPane,
      get holdSnapshot() { return holdSnapshot; },
      set holdSnapshot(value: typeof holdSnapshot) { holdSnapshot = value; },
      get releaseFeatures() { return releaseFeatures; },
      set releaseFeatures(value: typeof releaseFeatures) { releaseFeatures = value; },
      get releaseSnapshot() { return releaseSnapshot; },
      set releaseSnapshot(value: typeof releaseSnapshot) { releaseSnapshot = value; },
      get holdSubmitResult() { return holdSubmitResult; },
      set holdSubmitResult(value: typeof holdSubmitResult) { holdSubmitResult = value; },
      get releaseSubmitResult() { return releaseSubmitResult; },
      set releaseSubmitResult(value: typeof releaseSubmitResult) { releaseSubmitResult = value; }
    };
  }
}
export type UiDesktopPage = Awaited<ReturnType<typeof uiDesktopPage>>;

/** paneB as an idle Codex, its row in Agents' resting fold, which is opened (the page keeps it open from then on). */
async function restingCodex(s: UiSetup, page: Page): Promise<void> {
  await herdrRpc("pane.report_agent", { pane_id: s.paneB, source: "manual", agent: "codex", state: "idle" });
  const resting = page.locator(".agents-sidebar .agent-resting-label .agent-background-toggle");
  if (await resting.getAttribute("aria-expanded") === "false") await resting.click();
  await page.locator('.agents-sidebar .agent-resting-label .agent-background-toggle[aria-expanded="true"]').waitFor();
}

/** The main part's start: the desktop page's palette, the sidebar's status and the terminal's first input. */
async function uiMainA(s: UiSetup, a: UiDesktopPage) {
  const { origin, paneA, paneB, browser } = s;
  const { page, context, composer, pendingReady, inputs, workspaceHeader, agentRow, workspaceGroup, planned, paneFrames, inputStates } = a;
  {
    await page.locator(".composer .voice-mic").waitFor();
    console.log("PASS a desktop's chat on Auto offers the mic before Settings is asked");
    assert.equal(await workspaceHeader(workspaces[0]!).locator(".workspace-name").textContent(), "ovis-test-browser-a",
      "Spaces names the workspace rather than its current pane");
    assert.equal(await workspaceGroup(workspaces[0]!).locator(".pane-select").count(), 1, "a workspace has one representative selector");
    assert.equal(await page.locator(".workspace-contents, .sidebar-tab-heading, .sidebar-pane-item").count(), 0,
      "Spaces has no tab or pane tree");
    assert.equal(await agentRow(paneA).count(), 0, "a plain shell is absent from Agents");
    assert.equal(await agentRow(paneB).count(), 0, "another plain shell is absent from Agents");

    const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
    const paletteSearch = palette.getByRole("searchbox", { name: "Search panes and actions", exact: true });
    const selectedPane = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("ovis:selection") ?? "null")?.pane_id as string | undefined);
    const openPalette = async (): Promise<void> => {
      await page.keyboard.press("ControlOrMeta+Shift+k");
      await palette.waitFor();
      await until(async () => await paletteSearch.evaluate((input) => document.activeElement === input), "palette search takes focus");
    };
    await openPalette();
    await paletteSearch.fill("ovis-test-browser-b");
    await until(async () => await palette.locator(".palette-pane").count() === 1, "the other pane is the palette's only result");
    await page.keyboard.press("Tab");
    assert.equal(await palette.getByRole("button", { name: "Close command palette", exact: true }).evaluate((button) => document.activeElement === button), true,
      "Tab reaches the close button from search");
    await page.keyboard.press("Enter");
    await palette.waitFor({ state: "hidden" });
    assert.equal(await selectedPane(), paneA, "Enter on Close leaves the pane selection alone");

    // A reopened palette starts from an empty search in its first render, the DOM its opening commit
    // leaves (sampled by the observer before any later task): a render of the last search's results lets
    // a Tab that lands before the next one focus a row at an index the full list then gives to another (#608).
    await page.evaluate(() => {
      const frames: string[] = [];
      (window as unknown as { paletteFirstFrame: string[] }).paletteFirstFrame = frames;
      new MutationObserver((_, observer) => {
        const search = document.querySelector<HTMLInputElement>(".command-palette input[type=search]");
        if (!search) return;
        frames.push(search.value);
        observer.disconnect();
      }).observe(document.body, { childList: true, subtree: true });
    });
    await openPalette();
    assert.deepEqual(await page.evaluate(() => (window as unknown as { paletteFirstFrame: string[] }).paletteFirstFrame), [""],
      "a reopened palette's first render shows none of the last search's results");
    const otherPalettePane = palette.locator(`.palette-section[data-section="${workspaces[1]}"] .palette-pane`);
    for (const deadline = Date.now() + 5_000; ;) {
      await page.keyboard.press("Tab");
      if (await otherPalettePane.evaluate((button) => document.activeElement === button)) break;
      assert.ok(Date.now() < deadline, "Tab reaches the other pane's option");
    }
    await until(async () => await otherPalettePane.evaluate((button) =>
      document.activeElement === button && button.getAttribute("aria-selected") === "true"), "the focused option is highlighted");
    await page.keyboard.press("Enter");
    await palette.waitFor({ state: "hidden" });
    await until(async () => await selectedPane() === paneB, "Enter on the focused option selects that pane");
    await page.locator(`.pane-select[title^="${paneA} —"]`).click();
    await until(async () => await selectedPane() === paneA, "return to the first pane after palette selection");

    await openPalette();
    await paletteSearch.fill("ovis-test-browser-b");
    await until(async () => await palette.locator(".palette-pane").count() === 1, "IME check has a matching result to avoid activating");
    const paletteComposition = await paletteSearch.evaluate((input) => [
      { key: "Enter", isComposing: true },
      { key: "Enter", keyCode: 229 },
      { key: "ArrowUp", isComposing: true },
      { key: "ArrowDown", isComposing: true },
      { key: "Escape", isComposing: true },
      { key: "Escape", keyCode: 229 },
    ].map((init) => input.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }))));
    assert.deepEqual(paletteComposition, [true, true, true, true, true, true], "IME candidate, commit and cancel keys keep their default action");
    assert.equal(await palette.isVisible(), true, "IME Enter and Escape leave the palette open");
    assert.equal(await selectedPane(), paneA, "IME Enter never activates its matching pane");
    assert.equal(await paletteSearch.inputValue(), "ovis-test-browser-b", "IME cancellation leaves the query alone");
    await paletteSearch.press("Escape");
    await palette.waitFor({ state: "hidden" });

    const paletteViewport = page.viewportSize()!;
    for (const viewport of [{ width: 1280, height: 400 }, { width: 390, height: 600 }]) {
      await page.setViewportSize(viewport);
      await openPalette();
      await page.mouse.move(0, 0);
      assert.equal(await palette.locator(".palette-results").evaluate((list) => list.scrollHeight > list.clientHeight), true,
        "the short palette has a scrollable list");
      const optionCount = await palette.getByRole("option").count();
      const visibleActiveOption = () => palette.locator(".palette-results").evaluate((list) => {
        const option = list.querySelector<HTMLElement>('[aria-selected="true"]');
        if (!option) return false;
        const row = option.getBoundingClientRect();
        const bounds = list.getBoundingClientRect();
        return row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1;
      });
      await paletteSearch.press("ArrowUp");
      await until(async () => await paletteSearch.getAttribute("aria-activedescendant") === `palette-item-${optionCount - 1}` && await visibleActiveOption(),
        "ArrowUp wraps to the last visible palette option");
      if (process.env.UI_EVIDENCE_DIR) {
        mkdirSync(process.env.UI_EVIDENCE_DIR, { recursive: true });
        await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `palette-arrow-${viewport.width <= 640 ? "mobile" : "desktop"}.png`) });
      }
      await paletteSearch.press("ArrowDown");
      await until(async () => await paletteSearch.getAttribute("aria-activedescendant") === "palette-item-0" && await visibleActiveOption(),
        "ArrowDown wraps back to the first visible palette option");
      assert.equal(await paletteSearch.evaluate((input) => document.activeElement === input), true, "arrow navigation keeps typing focus in search");
      await paletteSearch.press("Escape");
      await palette.waitFor({ state: "hidden" });
    }
    // A pointer resting over the list keeps still while the arrow scrolls rows under it: the
    // browser's hover update after the scroll must not take the keyboard selection, and a real
    // pointer move still does.
    await page.setViewportSize({ width: 1280, height: 400 });
    const pluginsAnswer = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith("/plugins/actions"));
    await openPalette();
    const pluginsOffered = offeredPluginActions(((await (await pluginsAnswer).json()) as PluginActionsResponse).plugins, true, "").length;
    if (pluginsOffered > 0) await palette.locator(".palette-plugin-action").first().waitFor();
    const restingOptionCount = await palette.getByRole("option").count();
    const firstOption = (await palette.locator("#palette-item-0").boundingBox())!;
    await page.mouse.move(firstOption.x + firstOption.width / 2, firstOption.y + firstOption.height / 2);
    await until(async () => await paletteSearch.getAttribute("aria-activedescendant") === "palette-item-0", "the resting pointer is over the first option");
    await palette.locator(".palette-results").evaluate((list) => {
      const hovered: string[] = [];
      (window as unknown as { paletteHovered: string[] }).paletteHovered = hovered;
      list.addEventListener("mouseover", (event) => hovered.push((event.target as HTMLElement).closest("[role=option]")?.id ?? ""));
    });
    await paletteSearch.press("ArrowUp");
    await until(async () => await page.evaluate(() => (window as unknown as { paletteHovered: string[] }).paletteHovered.some((id) => id !== "" && id !== "palette-item-0")),
      "the scroll moves another option under the resting pointer");
    assert.equal(await paletteSearch.getAttribute("aria-activedescendant"), `palette-item-${restingOptionCount - 1}`,
      "a scroll under a resting pointer leaves the arrow's selection alone");
    const hoveredId = await page.evaluate(() => (window as unknown as { paletteHovered: string[] }).paletteHovered.findLast((id) => id !== "")!);
    const hoveredBox = (await palette.locator(`#${hoveredId}`).boundingBox())!;
    await page.mouse.move(hoveredBox.x + hoveredBox.width / 2 + 4, hoveredBox.y + hoveredBox.height / 2);
    await until(async () => await paletteSearch.getAttribute("aria-activedescendant") === hoveredId, "a real pointer move selects the option under it");
    await paletteSearch.press("Escape");
    await palette.waitFor({ state: "hidden" });
    await page.mouse.move(0, 0);
    await page.setViewportSize(paletteViewport);
    console.log("PASS palette buttons keep native Enter, IME keeps its keys, and arrow selection stays visible on short desktop and phone lists");
    await checkPaletteKeys(page, { workspaceId: workspaces[1]! });
    await checkFollowHerdrFocus(page, { workspaceId: workspaces[1]! });
    await checkClosedPaneKeyboard(page);

    const badge = page.locator(".pane-item.is-selected .badge");
    await herdrRpc("pane.report_agent", { pane_id: paneA, source: "manual", agent: "claude", state: "blocked" });
    await until(async () => await badge.getAttribute("data-status") === "blocked", "blocked baseline");
    await agentRow(paneA).locator('.badge[data-status="blocked"]').waitFor();
    assert.equal(await agentRow(paneA).locator('.agent-select[aria-current="true"]').count(), 1,
      "Agents independently marks its selected pane");
    assert.equal(await agentRow(paneA).getByRole("img", { name: /Agent Needs you/ }).count(), 1,
      "Agents uses a named, non-live status badge");
    assert.ok((await agentRow(paneA).locator(".agent-title").textContent())?.trim(), "an agent has a task title");
    let releasePoll!: () => void;
    const heldPoll = new Promise<void>((resolve) => { releasePoll = resolve; });
    releases.push(releasePoll);
    let pollChosen = false;
    let pollCaptured = false;
    let pollFinished = false;
    const unrouteHeldPoll = await routeDrained(page, rosterRead, async (route) => {
      if (pollChosen) { await route.continue(); return; }
      pollChosen = true;
      const response = await route.fetch();
      pollCaptured = true;
      await heldPoll;
      await route.fulfill({ response });
      pollFinished = true;
    });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await until(() => pollCaptured, "held machines snapshot");
    await herdrRpc("pane.report_agent", { pane_id: paneA, source: "manual", agent: "claude", state: "working" });
    await until(async () => await badge.getAttribute("data-status") === "working", "working event before poll");
    await agentRow(paneA).locator('.badge[data-status="working"]').waitFor();
    const runDot = agentRow(paneA).locator('.badge[data-status="working"] .sidebar-status-dot');
    assert.equal(await runDot.count(), 1, "RUN draws a dot");
    assert.equal(await agentRow(paneA).locator('.badge[data-status="working"] svg').count(), 0, "RUN draws no arc");
    assert.equal(await runDot.evaluate((dot) => getComputedStyle(dot).animationName), "sidebar-breathe", "the dot breathes");
    releasePoll();
    await until(() => pollFinished, "stale machines response released");
    await page.waitForTimeout(300); // fixed wait: the stale poll may not revert the RUN badge
    assert.equal(await badge.getAttribute("data-status"), "working", "stale poll must not revert RUN to INPUT");
    assert.equal(await agentRow(paneA).locator(".badge").getAttribute("data-status"), "working",
      "a stale poll must not revert the separate Agents list either");
    if (process.env.UI_EVIDENCE_DIR) {
      mkdirSync(process.env.UI_EVIDENCE_DIR, { recursive: true });
      await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "pane-status-poll.png") });
    }
    await unrouteHeldPoll();
    await herdrRpc("pane.report_agent", { pane_id: paneA, source: "manual", agent: "claude", state: "idle" });
    await page.locator(".pane-frame.is-current .chat-terminal-fallback").waitFor();
    await agentRow(paneA).locator('.badge[data-status="done"]').waitFor();
    const completionRoster = await (await context.request.get(`${origin}/api/machines`)).json() as { machines: Machine[] };
    const completionSnapshot = completionRoster.machines.find((machine) => machine.id === "local")?.snapshot;
    const completion = completionSnapshot?.panes.find((pane) => pane.pane_id === paneA);
    assert.equal(completion?.agent_status, "done", "the bridge retains the completed turn");
    assert.ok(completion?.finish_id && Number.isSafeInteger(completion.finish_id), "the completed turn has a server finish ID");
    assert.equal(typeof completionSnapshot?.finish_epoch, "string");
    const finishKey = `ovis:finish:local:${encodeURIComponent(completionSnapshot!.finish_epoch!)}:${encodeURIComponent(paneA)}`;
    assert.equal(await page.locator(".pane-frame.is-current [data-pane-content]").count(), 0, "an unavailable conversation is not presented content");
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), finishKey), null, "an unavailable chat does not acknowledge its finish");
    await page.locator(".view-switch").getByRole("button", { name: "Terminal", exact: true }).click();
    await page.locator(".pane-frame.is-current .terminal-stack[data-pane-content]").waitFor();
    await agentRow(paneA).locator('.badge[data-status="idle"]').waitFor();
    assert.equal(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.id, finishKey), completion.finish_id,
      "presenting terminal output acknowledges exactly the bridge's completed turn");
    await page.locator(".view-switch").getByRole("button", { name: "Chat", exact: true }).click();
    console.log("PASS delayed machines poll preserves newer status; unavailable chat keeps DONE until terminal content is presented");

    await traceRosterRow(page, "local", paneB, async (rowShown) => {
      await restingCodex(s, page);
      await rowShown(agentRow(paneB));
    });
    assert.equal(await page.locator(".machine-group .machine-header").count(), 0, "the lone Host is drawn without its header");
    assert.equal(await page.getByRole("button", { name: "New workspace", exact: true }).count(), 1, "its + offers New workspace");
    // the terminal marks its presented screen (data-pane-content) only in the Terminal view
    await page.locator(".view-switch").getByRole("button", { name: "Terminal", exact: true }).click();
    await page.locator(`.pane-frame.is-current[data-layout-pane="${paneA}"] .terminal-stack[data-pane-content]`).waitFor();
    const leftA = paneFrames.length;
    await agentRow(paneB).locator(".agent-select").click();
    await agentRow(paneB).locator('.agent-select[aria-current="true"]').waitFor();
    assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.getItem("ovis:selection") ?? "null")),
      { machine_id: "local", pane_id: paneB }, "Agent selection retains its machine and pane target");
    await agentRow(paneA).locator(".agent-select").click();
    await agentRow(paneA).locator('.agent-select[aria-current="true"]').waitFor();
    // A visited tab's pane may stay attached with its screen drawn (#1061), and a mirrored pane (no PTY host) sends no
    // output for a screen that holds still (#5054): A's terminal must present its screen, and if it was detached on the
    // way, it must be attached again and drawn after that attach.
    await until(async () => {
      const since = paneFrames.slice(leftA).filter((frame) => frame.pane_id === paneA).map((frame) => frame.type);
      const detached = since.lastIndexOf("detach");
      const attached = detached < 0 ? -1 : since.indexOf("attach", detached);
      const drawn = detached < 0 || (attached >= 0 && since.includes("pty-data", attached));
      return drawn && await page.locator(`.pane-frame.is-current[data-layout-pane="${paneA}"] .terminal-stack[data-pane-content]`).isVisible();
    }, "returning from Agents paints the current pane");
    await page.locator(".view-switch").getByRole("button", { name: "Chat", exact: true }).click();
    await workspaceHeader(workspaces[0]!).locator('.workspace-select[aria-current="true"]').waitFor();

    const cachedRoster = await (await context.request.get(`${origin}/api/machines`)).json() as { machines: Machine[] };
    const offlineMachines = cachedRoster.machines.map((machine) => ({
      ...machine,
      state: "disconnected" as const,
      snapshot: machine.snapshot && { ...machine.snapshot, panes: machine.snapshot.panes.map((pane) => ({ ...pane, plan: { done: 1, total: 4, current: "Writing the parser" } })) },
    }));
    const offlineContext = await appContext(browser, { viewport: { width: 1280, height: 800 } });
    let offlineEvidence: BrowserEvidenceSession | undefined;
    try {
      await offlineContext.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", alertsOn: false })));
      await offlineContext.route(rosterRead, (route) => route.fulfill({ json: { machines: offlineMachines } }));
      await offlineContext.route(rosterStream, (route) => route.fulfill({
        contentType: "text/event-stream", body: `retry: 60000\ndata: ${JSON.stringify({ type: "machines", machines: offlineMachines })}\n\n`,
      }));
      await offlineContext.routeWebSocket(/\/ws(?:\?|$)/, (socket) => socket.close({ code: 1000, reason: "Offline cached roster" }));
      const offlinePage = await offlineContext.newPage();
      offlineEvidence = evidenceDirectory ? await watchBrowserEvidence(offlineContext, offlinePage, "offline-cached-roster") : undefined;
      await offlinePage.goto(`${origin}/?pane=${encodeURIComponent(paneA)}`);
      const offlineResting = offlinePage.locator(".agents-sidebar .agent-resting-label .agent-background-toggle");
      if (await offlineResting.getAttribute("aria-expanded") === "false") await offlineResting.click();
      await offlinePage.locator('.agents-sidebar .agent-resting-label .agent-background-toggle[aria-expanded="true"]').waitFor();
      const offlineAgent = offlinePage.locator(`.agents-sidebar .agent-item[data-machine="local"][data-pane="${paneB}"] .agent-select`);
      await offlineAgent.waitFor();
      assert.equal(await offlineAgent.isDisabled(), true, "a cached offline agent cannot select its pane");
      const offlineWorkspace = offlinePage.locator('.machine-offline').first();
      assert.equal(await offlineWorkspace.evaluate((element) => (element as HTMLElement).inert), true,
        "offline workspace controls use native inert handling");
      assert.equal(await offlineWorkspace.evaluate((element) => {
        const button = element.querySelector<HTMLButtonElement>("button");
        button?.focus();
        return element.contains(document.activeElement);
      }), false, "offline workspace controls cannot take keyboard focus");
      const selectionBefore = await offlinePage.evaluate(() => sessionStorage.getItem("ovis:selection"));
      await offlineAgent.dispatchEvent("click");
      assert.equal(await offlinePage.evaluate(() => sessionStorage.getItem("ovis:selection")), selectionBefore,
        "offline Agent clicks leave the current selection unchanged");
      await offlinePage.locator(".view-switch").waitFor();
      assert.equal(await offlinePage.locator(".bg-tasks-plan").count(), 0, "an offline PC's cached plan offers no plan chip");
    } catch (error) {
      await offlineEvidence?.captureFailure(error);
      throw error;
    } finally {
      if (offlineEvidence) await offlineEvidence.finish();
      await offlineContext.close();
    }
    console.log("PASS Agents excludes shells, survives PC folds, selects its machine target and disables offline rows");

    let backgroundPeer: "working" | "done" | "blocked" | "idle" | null = null;
    const unrouteBackground = await routeDrained(page, rosterRead, async (route) => {
      const response = await route.fetch();
      const body = await response.json() as { machines: { snapshot?: SessionSnapshot }[] };
      for (const machine of body.machines) {
        const pane = machine.snapshot?.panes.find((pane) => pane.pane_id === paneA);
        if (!pane || !machine.snapshot) continue;
        Object.assign(pane, { agent_status: "done", background_tasks: 1, background_wait: true });
        if (backgroundPeer) {
          const peer = { ...pane, pane_id: `${paneA}-background-peer`, agent_status: backgroundPeer, background_wait: undefined };
          machine.snapshot.panes.push(peer);
          const tab = machine.snapshot.tabs.find((tab) => tab.tab_id === pane.tab_id);
          if (tab) tab.agent_status = backgroundPeer === "blocked" ? "blocked" : "done";
        }
      }
      await route.fulfill({ response, json: body });
    });
    const readBackground = async (peer: typeof backgroundPeer): Promise<void> => {
      backgroundPeer = peer;
      await page.evaluate(([paneId, peer]) => {
        (window as unknown as { __rewriteMachinesFrame?: (data: string) => string }).__rewriteMachinesFrame = (data) => {
          let payload: { type?: string; machines?: { snapshot?: SessionSnapshot | null }[] };
          try { payload = JSON.parse(data); } catch { return data; }
          if (payload.type !== "machines") return data;
          for (const machine of payload.machines ?? []) {
            const pane = machine.snapshot?.panes.find((pane) => pane.pane_id === paneId);
            if (!pane || !machine.snapshot) continue;
            Object.assign(pane, { agent_status: "done", background_tasks: 1, background_wait: true });
            if (peer) {
              machine.snapshot.panes.push({ ...pane, pane_id: `${paneId}-background-peer`, agent_status: peer, background_wait: undefined });
              const tab = machine.snapshot.tabs.find((tab) => tab.tab_id === pane.tab_id);
              if (tab) tab.agent_status = peer === "blocked" ? "blocked" : "done";
            }
          }
          return JSON.stringify(payload);
        };
        document.dispatchEvent(new Event("visibilitychange"));
      }, [paneA, peer] as const);
    };
    await readBackground(null);
    const waitingBadge = agentRow(paneA).locator(".badge[data-status=waiting]");
    await waitingBadge.waitFor();
    assert.equal((await waitingBadge.textContent())?.trim(), "Background");
    assert.equal(await waitingBadge.getAttribute("title"), "Agent waiting on background work");
    assert.equal(await waitingBadge.locator("svg").count(), 0, "BG draws no arc any more");
    const ring = waitingBadge.locator(".sidebar-status-dot");
    assert.equal(await ring.count(), 1, "BG draws a ring");
    assert.deepEqual(await ring.evaluate((dot) => { const style = getComputedStyle(dot); return { hollow: style.backgroundColor === "rgba(0, 0, 0, 0)", bordered: parseFloat(style.borderTopWidth) > 0, animation: style.animationName }; }), { hollow: true, bordered: true, animation: "none" }, "the ring is hollow, bordered and still");
    await page.locator('.composer-status[data-status="waiting"] strong.visually-hidden', { hasText: "Background" }).waitFor();
    for (const peer of ["working", "done", "blocked", "idle"] as const) {
      await readBackground(peer);
      const expected = peer === "idle" ? "waiting" : peer;
      await page.locator(`.tab-strip-tab[aria-selected="true"] .tab-strip-dot[data-status="${expected}"]`).waitFor();
    }
    await readBackground(null);
    if (process.env.UI_EVIDENCE_DIR) {
      const viewport = page.viewportSize()!;
      const themeBefore = await page.evaluate(() => document.documentElement.dataset.theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        for (const theme of ["dark", "light"]) {
          await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
          await page.locator('.composer-status[data-status="waiting"]').waitFor();
          await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `background-wait-${width}-${theme}.png`), animations: "disabled" });
          if (width === 390) {
            const drawer = page.locator('button[aria-controls="workspace-drawer"]');
            await drawer.click();
            await waitingBadge.waitFor();
            await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `background-wait-${width}-${theme}-drawer.png`), animations: "disabled" });
            await page.mouse.click(page.viewportSize()!.width - 8, page.viewportSize()!.height / 2);
            await page.locator("#workspace-drawer.is-open").waitFor({ state: "detached" });
          }
        }
      }
      await page.setViewportSize(viewport);
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, themeBefore);
    }
    await unrouteBackground();
    await page.evaluate(() => {
      delete (window as unknown as { __rewriteMachinesFrame?: unknown }).__rewriteMachinesFrame;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitingBadge.waitFor({ state: "detached" });
    console.log("PASS a pane whose turn ended on its background work reads BG in the sidebar and the composer, and its status again once it does not");
    const unroutePlanned = await planned(page);
    await page.evaluate(([pane, plan]) => {
      (window as unknown as { __rewriteMachinesFrame?: (data: string) => string }).__rewriteMachinesFrame = (data) => {
        let payload: { type?: string; machines?: { snapshot?: { panes: { pane_id: string }[] } }[] };
        try { payload = JSON.parse(data); } catch { return data; }
        if (payload.type !== "machines") return data;
        for (const machine of payload.machines ?? []) for (const p of machine.snapshot?.panes ?? []) if (p.pane_id === pane) Object.assign(p, { plan });
        return JSON.stringify(payload);
      };
    }, [paneA, { done: 1, total: 4, current: "Writing the parser" }] as const);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const planChip = page.getByRole("button", { name: /^Plan: 1 of 4 done/ });
    await planChip.waitFor();
    assert.equal((await agentRow(paneA).locator("[data-testid=plan-progress]").textContent())?.trim(), "1/4");
    assert.equal(await page.locator(".plan-button").count(), 0, "the header carries no plan button");
    await planChip.click();
    const planList = page.getByRole("dialog", { name: /^Plan/ });
    await until(async () => await planList.locator(".bg-step").count() === 4, "the plan's steps");
    assert.deepEqual(await planList.locator(".bg-step .bg-task-title").allTextContents(), ["Read the code", "Write the parser", "Write the panel", "Ship it"]);
    assert.equal(await planList.locator(".bg-step.is-in_progress .bg-step-active").textContent(), "Writing the parser");
    assert.match(await planList.locator(".menu-heading").first().textContent() ?? "", /1 of 4 done/);
    if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "plan-list.png") });
    await page.keyboard.press("Escape");
    await planList.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("bg-tasks-toggle")), true, "the focus goes back to the chip");
    // the plan is done with and emptied (Claude Code clears its task list) while the list is open:
    // nothing is left to list, so the list closes and the chip goes instead of standing empty
    await planChip.click();
    await until(async () => await planList.locator(".bg-step").count() === 4, "the plan's steps again");
    await unroutePlanned();
    await page.evaluate(() => { delete (window as unknown as { __rewriteMachinesFrame?: unknown }).__rewriteMachinesFrame; });
    await page.unroute(`**/api/pane/plan?pane_id=${encodeURIComponent(paneA)}`);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await planList.waitFor({ state: "detached" });
    await planChip.waitFor({ state: "detached" });
    console.log("PASS a pane's plan opens from the composer's chip as a list of its steps");

    // Use a real browser paste: keydown must not send Ctrl+V (0x16) to the agent,
    // where it can trigger image paste against the server's unrelated clipboard.
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await page.locator(".view-switch").getByRole("button", { name: "Terminal", exact: true }).click();
    await pendingReady(paneA);
    const fileInputSocket = inputStates.get(paneA)?.socket;
    assert.ok(fileInputSocket, "the current pane has an input-ready attachment");
    await checkTerminalFileInput(page, fileInputSocket);
    const terminalInput = page.locator(".pane-frame.is-current .xterm-helper-textarea");
    // Chrome on macOS pastes with ⌘V alone: its Ctrl+V pastes nothing, and must send nothing either
    const mac = process.platform === "darwin";
    if (mac) {
      await terminalInput.focus();
      const beforeCtrlV = inputs.length;
      await page.keyboard.press("Control+v");
      await page.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: Ctrl+V may send no control key
      assert.deepEqual(inputs.slice(beforeCtrlV), [], "Ctrl+V must never send the image-paste control key");
    }
    for (const [shortcut, text] of [
      [mac ? "Meta+v" : "Control+v", "# terminal paste 한글"],
      [mac ? "Meta+v" : "Control+v", "# first line\n# second line"],
      ...mac ? [] : [["Control+Shift+v", "# plain text paste"]],
    ]) {
      await page.evaluate((value) => navigator.clipboard.writeText(value), text!);
      await terminalInput.focus();
      const beforePaste = inputs.length;
      await page.keyboard.press(shortcut!);
      await until(() => inputs.length > beforePaste, `terminal ${shortcut}`);
      const pasted = inputs.slice(beforePaste);
      assert.equal(pasted.length, 1, "paste must send the text exactly once");
      assert.equal(pasted[0]!.pane_id, paneA);
      assert.equal(
        pasted[0]!.text.replace(/^\x1b\[200~/, "").replace(/\x1b\[201~$/, ""),
        text!.replace(/\n/g, "\r"),
        "paste must send clipboard text, never the image-paste control key",
      );
      const beforeCancel = inputs.length;
      await page.keyboard.press("Control+c");
      await until(() => inputs.length > beforeCancel, "terminal Ctrl+C");
      assert.equal(inputs.at(-1)?.text, "\x03", "other terminal control keys must still work");
    }
    // xterm collapses Shift+Enter into CR unless the terminal supplies a newline chord.
    for (const [shortcut, expected] of [
      ["Enter", "\r"],
      ["Shift+Enter", "\x1b\r"],
      ["Alt+Enter", "\x1b\r"],
    ]) {
      await terminalInput.focus();
      const beforeEnter = inputs.length;
      await page.keyboard.press(shortcut!);
      await until(() => inputs.length > beforeEnter, `terminal ${shortcut}`);
      await page.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: no second copy of the shortcut sequence may arrive
      assert.deepEqual(inputs.slice(beforeEnter).map(({ pane_id, text }) => ({ pane_id, text })),
        [{ pane_id: paneA, text: expected }], `${shortcut} must send its sequence exactly once`);
    }
    // A composition commit belongs to xterm/IME; the custom binding must not replace it.
    for (const composition of [{ isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }]) {
      const beforeIme = inputs.length;
      await terminalInput.dispatchEvent("keydown", {
        key: "Enter", code: "Enter", shiftKey: true, ...composition, bubbles: true, cancelable: true,
      });
      await page.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: no ESC-CR may be sent during composition
      assert.equal(inputs.slice(beforeIme).some(({ text }) => text === "\x1b\r"), false,
        "IME commits must not receive the custom Shift+Enter sequence");
    }
    // compositionend queues its send for the next timer. A following non-composing
    // Shift+Enter must let xterm flush that commit before sending the newline.
    await terminalInput.focus();
    const beforeCommittedIme = inputs.length;
    await terminalInput.evaluate(async (element) => {
      const textarea = element as HTMLTextAreaElement;
      textarea.value = "";
      textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      textarea.value = "한";
      textarea.dispatchEvent(new CompositionEvent("compositionupdate", { data: "한", bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      textarea.dispatchEvent(new CompositionEvent("compositionend", { data: "한", bubbles: true }));
      const enter = { key: "Enter", code: "Enter", keyCode: 13, which: 13,
        shiftKey: true, isComposing: false, bubbles: true, cancelable: true };
      textarea.dispatchEvent(new KeyboardEvent("keydown", enter));
      textarea.dispatchEvent(new KeyboardEvent("keyup", enter));
    });
    await until(() => inputs.length >= beforeCommittedIme + 2, "IME commit followed by Shift+Enter");
    await page.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: nothing beyond the commit and one Shift+Enter may arrive
    assert.deepEqual(inputs.slice(beforeCommittedIme).map(({ pane_id, text }) => ({ pane_id, text })),
      [{ pane_id: paneA, text: "한" }, { pane_id: paneA, text: "\x1b\r" }],
      "a pending IME commit must precede Shift+Enter without a delayed duplicate");
    console.log("PASS terminal Shift+Enter sends a newline chord once and preserves Enter, Alt+Enter and IME");
    console.log("PASS pending IME commit precedes Shift+Enter without duplicate text");
    // a pane shortcut switches panes and types nothing: xterm used to send ESC[1;6B / ESC[1;6A too
    const selectedTitle = () => page.locator(".pane-item.is-selected .pane-select").getAttribute("title");
    // A pane just picked shows the lens of the pane before it for a moment, and the message box
    // of that lens can take the focus back: the key waits until the terminal still has it two frames on.
    const focusTerminal = () => until(async () => {
      await terminalInput.focus();
      return page.evaluate(() => new Promise<boolean>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() =>
        resolve(document.activeElement?.classList.contains("xterm-helper-textarea") ?? false)))));
    }, "the terminal holds the focus");
    for (const key of ["ControlOrMeta+Shift+ArrowDown", "ControlOrMeta+Shift+ArrowUp"]) {
      await focusTerminal();
      const beforeSwitch = inputs.length;
      await page.keyboard.press(key);
      await until(async () => !(await selectedTitle())?.startsWith(`${paneA} —`), `${key} leaves the pane`);
      await page.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: the shortcut may reach no pane
      assert.deepEqual(inputs.slice(beforeSwitch), [], `${key} must not reach a pane`);
      await page.locator(`.pane-select[title^="${paneA} —"]`).click();
      await until(async () => (await selectedTitle())?.startsWith(`${paneA} —`) === true, "back on the first pane");
    }
    await page.locator(".view-switch").getByRole("button", { name: "Chat", exact: true }).click();
    await composer.waitFor();
    await composer.focus();
    await page.keyboard.press("ControlOrMeta+Shift+ArrowDown");
    await until(async () => !(await selectedTitle())?.startsWith(`${paneA} —`), "the empty message box leaves the pane");
    await page.locator(`.pane-select[title^="${paneA} —"]`).click();
    await until(async () => (await selectedTitle())?.startsWith(`${paneA} —`) === true, "back on the first pane");
    await composer.fill("draft");
    await page.keyboard.press("ControlOrMeta+Shift+ArrowUp");
    await page.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: the shortcut may not switch pane while the draft has text that way
    assert.ok((await selectedTitle())?.startsWith(`${paneA} —`), "a draft keeps Mod+Shift+arrows while they select text");
    assert.deepEqual(await composer.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]), [0, 5], "up selected the draft");
    await page.keyboard.press("ControlOrMeta+Shift+ArrowUp");
    await until(async () => !(await selectedTitle())?.startsWith(`${paneA} —`), "a draft selected to its start lets the pane shortcut go");
    await page.locator(`.pane-select[title^="${paneA} —"]`).click();
    await until(async () => (await selectedTitle())?.startsWith(`${paneA} —`) === true, "back on the first pane");
  }
}

/** A part's end on the desktop page: no page error and no CSP violation on any page the part loaded. */
async function uiDesktopEnd(a: UiDesktopPage, loaded: string): Promise<void> {
  assert.equal(errors.length, 0, errors.join("\n"));
  assertCspClean(csp, loaded);
  if (a.pageEvidence) await a.pageEvidence.finish();
  await a.page.close();
}

try {
  const s = await uiSetup();
  if (part === "main") {
    const a = await uiDesktopPage(s);
    await uiMainA(s, a);
    await uiComposerStart(shared, s, a);
    await uiStartupPromptFlow(shared, s, a);
    await uiDesktopEnd(a, "the desktop page, its palette, Settings and the startup prompt load with no CSP violation");
  }
  if (part === "queue") {
    const a = await uiDesktopPage(s);
    // paneB as the main part leaves it
    await restingCodex(s, a.page);
    const b = await uiComposerQueue(shared, s, a);
    await uiSuggestionFlow(shared, s, a, b);
    await uiDesktopEnd(a, "the pending messages, the held queue and Claude's suggestion load with no CSP violation");
  }
  if (part === "uploads") {
    const a = await uiDesktopPage(s);
    // the panes as the main and queue parts leave them: paneB an idle Codex in the opened resting fold, paneA the
    // foreground Pi the queue part starts
    await restingCodex(s, a.page);
    await startPi(shared, s);
    await uiComposerFiles(shared, s, a);
    const w = await uiWorkspacesFlow(shared, s, a);
    // as the queue part's end leaves them: paneB an idle Claude, which the phone pages read, and paneA the desktop
    // page's pane, so the close check's click on its workspace's row moves there from another
    await herdrRpc("pane.report_agent", { pane_id: s.paneB, source: "manual", agent: "claude", state: "idle" });
    await a.selectPane(s.paneA);
    await uiPhonesFlow(shared, s, a, w);
  }
  await uiOtherPart(shared, s);
} catch (error) {
  for (const evidence of evidenceSessions) {
    if (evidence.isOpen()) await evidence.captureFailure(error);
  }
  throw error;
} finally {
  for (const evidence of evidenceSessions) await evidence.finish();
  await Promise.all(releases.map(async (release) => { await release(); }));
  await browser?.close();
  await server?.stop();
  // a worktree checkout the run made goes with it: herdr removes the checkout, then its workspace.
  // The roster says what was made, so a create whose answer never arrived is removed too.
  if (repo) {
    const repoRoot = realpathSync(repo);
    const snapshot = await sessionSnapshot().catch(() => null);
    for (const workspace of snapshot?.workspaces ?? []) {
      if (workspace.worktree?.is_linked_worktree && workspace.worktree.repo_root === repoRoot && !worktreeWorkspaces.includes(workspace.workspace_id)) worktreeWorkspaces.push(workspace.workspace_id);
    }
  }
  for (const id of worktreeWorkspaces) {
    await herdrRpc("worktree.remove", { workspace_id: id, force: true }).catch(() => undefined);
    await workspaceClose(id).catch(() => undefined);
  }
  // herdr keeps the repository's folder under its worktree directory once the checkout is gone: only an empty one is ours to drop
  if (repo) try { rmdirSync(join(homedir(), ".herdr", "worktrees", basename(repo))); } catch { /* not there, or not empty: not ours */ }
  for (const id of workspaces) await workspaceClose(id);
  rmSync(root, { recursive: true, force: true });
}


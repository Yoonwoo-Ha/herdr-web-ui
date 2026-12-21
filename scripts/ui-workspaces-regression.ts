/**
 * The workspaces of scripts/ui-regression.ts's desktop flow, each run from it after that part's composer: folders,
 * worktrees, tabs, the phone pages and a pane's close (its `uploads` part), the startup prompt (its `main` part), and
 * Claude's suggestion and the split drag (its `queue` part). `a` is the part's desktop page, `b` what the queue part's
 * composer left.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Request as BrowserRequest } from "playwright-core";
import { workspaceCreate, herdrRpc, sessionSnapshot, workspaceClose } from "../apps/host/herdr/client.ts";
import type { WorkspaceCreated, WorktreeOpened } from "../packages/protocol/protocol.ts";
import { rewriteMachinesFrames } from "./machines-frame-rewrite.ts";
import { contextMenuKey } from "./context-menu-key.ts";
import { checkFolderFilter, checkNewFolder } from "./folder-filter-regression.ts";
import { openSettingsPage } from "./settings-page.ts";
import { watchCsp, assertCspClean } from "./csp-violations.ts";
import { routeDrained } from "./drained-route.ts";
import { openLens } from "./header-lens.ts";
import { appContext } from "./app-context.ts";
import type { UiShared, UiSetup, UiDesktopPage } from "./ui-regression.ts";
import type { UiComposerQueue } from "./ui-composer-regression.ts";
import { testGitEnv } from "./test-git.ts";

/** The `uploads` part's workspaces, after its composer: folders, worktrees and tabs. What it returns is the workspace made. */
export async function uiWorkspacesFlow(m: UiShared, s: UiSetup, a: UiDesktopPage) {
  const { releases, root, until, workspaces, worktreeWorkspaces, errors, evidenceDirectory, watchBrowserEvidence, csp } = m;
  const { origin, browser } = s;
  const { page, workspaceHeader, agentRow, painted, workspaceGroup, setPageHidden } = a;
  // the main part's statements as they stood in its block there
  {
    console.log("PASS one pick attaches up to 100 files and names what it left out");

    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => { releaseCreate = resolve; });
    releases.push(releaseCreate);
    let createRequests = 0;
    let createCwd: string | null = null;
    await page.route("**/api/workspace/create", async (route) => {
      createRequests += 1;
      const body = route.request().postDataJSON() as { cwd?: string | null };
      createCwd = typeof body.cwd === "string" ? body.cwd : null;
      await createGate;
      await route.continue();
    });
    await page.getByRole("button", { name: "New workspace", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: /^New workspace/ });
    await dialog.getByLabel(/^Directory/).fill("~");
    await dialog.getByRole("button", { name: "Browse", exact: true }).click();
    // A runner's home may have no visible subfolders. Wait for the resolved home itself.
    await dialog.locator('.dir-browser[aria-busy="false"] .dir-browser-path[title]:not([title=""])')
      .getByText("~", { exact: true }).waitFor();
    assert.equal(await dialog.getByLabel(/^Directory/).inputValue(), "~", "Browse keeps the home-relative form");
    await dialog.getByRole("button", { name: "Browse", exact: true }).click();
    await dialog.getByLabel(/^Directory/).fill(root);
    await checkFolderFilter(page, dialog, () => createRequests);
    await dialog.getByRole("button", { name: "Browse", exact: true }).click();
    await dialog.getByRole("searchbox", { name: "Filter folders" }).waitFor();
    await dialog.locator(".dir-browser-item", { hasText: /^a$/ }).click();
    await until(async () => (await dialog.getByLabel(/^Directory/).inputValue()).endsWith("/a"), "Directory follows Browse into a");
    await checkNewFolder(page, dialog, () => createRequests, "made-here");
    await dialog.getByLabel("Optional workspace label", { exact: true }).fill("ovis-test-browser-created");
    await dialog.getByRole("button", { name: "Start", exact: true }).click();
    await until(() => createRequests === 1, "creation started");
    const madeHere = join(root, "a", "made-here");
    // a fixture root under the home folder (TMPDIR=$HOME/...) is sent home-relative, as Browse shows it
    const madeHereFromHome = madeHere.startsWith(`${homedir()}/`) ? `~${madeHere.slice(homedir().length)}` : madeHere;
    assert.ok(createCwd === madeHere || createCwd === madeHereFromHome, `Start uses the folder Browse is showing: ${createCwd}`);
    await page.keyboard.press("Escape");
    assert.equal(await dialog.isVisible(), true, "in-flight creation cannot be dismissed");
    assert.equal(await dialog.getByRole("button", { name: "Close dialog" }).isDisabled(), true);
    const createdResponse = page.waitForResponse((response) => response.url().endsWith("/api/workspace/create"));
    releaseCreate();
    const created = await (await createdResponse).json() as WorkspaceCreated;
    workspaces.push(created.workspace_id);
    await dialog.waitFor({ state: "hidden" });
    await until(async () => (await page.locator(`.pane-select[title^="${created.pane_id} —"]`).getAttribute("aria-current")) === "true", "created pane selected");
    assert.equal(createRequests, 1);
    console.log("PASS session creation stays pending and opens one owned workspace");

    m.repo = join(root, `ovis-test-repo-${process.pid.toString(36)}`);
    mkdirSync(m.repo);
    const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=ovis test", "-c", "user.email=test@example.invalid", ...args], { cwd: (m.repo ?? undefined) as string, env: testGitEnv(), stdout: "pipe", stderr: "pipe" }); // Bun reads an undefined cwd as the current one
    assert.equal(git("init", "-q", "-b", "main").exitCode, 0, "git init");
    writeFileSync(join(m.repo, "README.md"), "worktree fixture\n");
    assert.equal(git("add", "README.md").exitCode, 0);
    assert.equal(git("commit", "-q", "-m", "fixture").exitCode, 0, "git commit");
    const repoWorkspace = await workspaceCreate({ cwd: m.repo, label: "ovis-test-repo" });
    workspaces.push(repoWorkspace.workspace.workspace_id);
    const repoRow = workspaceHeader(repoWorkspace.workspace.workspace_id);
    await repoRow.waitFor();
    await repoRow.locator(".workspace-select").click({ button: "right" });
    const unmarkedRepoMenu = page.getByRole("menu");
    await unmarkedRepoMenu.getByRole("menuitem", { name: "New worktree", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await unmarkedRepoMenu.waitFor({ state: "detached" });
    const initialResponse = await fetch(`${origin}/api/worktree/create`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace_id: repoWorkspace.workspace.workspace_id, branch: "browser/initial", label: "Existing checkout" }),
    });
    assert.equal(initialResponse.status, 200, "an existing branch fixture is created through the owned workspace API");
    const initialWorktree = await initialResponse.json() as WorktreeOpened;
    worktreeWorkspaces.push(initialWorktree.workspace_id);
    const initialRow = page.locator(`.worktree-children .workspace-group[data-workspace="${initialWorktree.workspace_id}"]`);
    await until(async () => await initialRow.locator(".workspace-name").textContent() === "Existing checkout", "a named worktree's row is titled by its workspace name");
    assert.equal(await initialRow.locator(".workspace-branch-tail").textContent(), "browser/initial", "the list API discovers an existing worktree's branch, said dim at the row's end (a prefix that is no kind of change stays)");
    assert.equal(await repoRow.locator(".workspace-name").textContent(), "ovis-test-repo", "the parent keeps its workspace name");
    let releaseWorktreeList!: () => void;
    const heldWorktreeList = new Promise<void>((resolve) => { releaseWorktreeList = resolve; });
    releases.push(releaseWorktreeList);
    let worktreeListCaptured = false;
    let staleWorktreeListFinished = false;
    let freshWorktreeListFinished = false;
    await page.route("**/api/worktree/inventory?*", async (route) => {
      const response = await route.fetch();
      if (!worktreeListCaptured) {
        worktreeListCaptured = true;
        await heldWorktreeList;
        await route.fulfill({ response });
        staleWorktreeListFinished = true;
      } else {
        await route.fulfill({ response });
        freshWorktreeListFinished = true;
      }
    });
    await setPageHidden(true);
    await setPageHidden(false);
    await until(() => worktreeListCaptured, "a pre-create worktree inventory is held");
    await repoRow.locator(".workspace-select").click();
    await repoRow.locator(".workspace-toggle").click();
    await initialRow.waitFor({ state: "detached" });
    await repoRow.locator(".workspace-select").click({ button: "right" });
    const repoMenu = page.getByRole("menu");
    await repoMenu.waitFor();
    const repoActions = await repoMenu.getByRole("menuitem").allTextContents();
    assert.deepEqual(repoActions, ["Pin workspace", "New tab with agent…", "Rename workspace", "Earlier sessions…", "Close group", "New worktree", "Open worktree…", "Expand"],
      "a folded repository group has native workspace and worktree actions");
    await page.keyboard.press("Escape");
    await repoMenu.waitFor({ state: "detached" });
    await repoRow.locator(".workspace-select").click({ button: "right" });
    await repoMenu.waitFor();
    assert.deepEqual(await repoMenu.getByRole("menuitem").allTextContents(), repoActions,
      "a repository group's explicit menu and right-click menu have identical actions");
    await page.getByRole("menuitem", { name: "New worktree", exact: true }).click();
    const newWorktree = page.getByRole("dialog", { name: /^New worktree/ });
    await newWorktree.waitFor();
    const suggested = await newWorktree.getByLabel(/^Branch/).inputValue();
    assert.match(suggested, /^worktree\/[a-z]+-[a-z]+-[0-9a-f]{4}$/);
    assert.equal(await newWorktree.getByLabel(/^Name/).inputValue(), suggested.replace("/", "-"));
    await newWorktree.getByLabel(/^Branch/).fill("browser/sidebar");
    const worktreeAgent = newWorktree.getByRole("combobox", { name: "Agent" });
    await worktreeAgent.click();
    await page.getByRole("option", { name: "Shell", exact: true }).click();
    assert.equal((await worktreeAgent.textContent())?.trim(), "Shell");
    assert.equal(await newWorktree.getByLabel(/^Name/).inputValue(), "browser-sidebar");
    await newWorktree.getByLabel(/^Name/).fill("Sidebar redesign");
    const worktreeResponse = page.waitForResponse((response) => response.url().endsWith("/api/worktree/create"));
    await newWorktree.getByRole("button", { name: "Create worktree", exact: true }).click();
    const worktree = await (await worktreeResponse).json() as WorktreeOpened;
    worktreeWorkspaces.push(worktree.workspace_id);
    assert.equal(worktree.branch, "browser/sidebar");
    await newWorktree.waitFor({ state: "detached" });
    await until(async () => (await page.locator(`.pane-select[title^="${worktree.pane_id} —"]`).getAttribute("aria-current")) === "true", "the worktree's pane is selected");
    const childRow = page.locator(`.worktree-children .workspace-group[data-workspace="${worktree.workspace_id}"]`);
    const childHeader = childRow.locator(":scope > .workspace-header");
    assert.equal(await repoRow.locator(".sidebar-drag-handle").count(), 0, "the parent workspace has no reorder grip column");
    assert.equal(await childHeader.locator(".sidebar-drag-handle").count(), 0, "the branch workspace has no reorder grip column");
    assert.equal(await repoRow.locator(".workspace-select").getAttribute("draggable"), "true", "the parent workspace row supports dragging");
    assert.equal(await childHeader.locator(".workspace-select").getAttribute("draggable"), "true", "the branch workspace row supports dragging");
    await until(async () => await childHeader.locator(".workspace-name").textContent() === "Sidebar redesign", "a newly created child is titled by the name it was given");
    assert.equal(await childHeader.locator(".workspace-branch-tail").textContent(), "browser/sidebar", "its branch follows the name at the row's end");
    assert.equal(await repoRow.locator(".workspace-toggle").getAttribute("aria-expanded"), "true", "creation expands a previously folded parent");
    assert.equal(await page.locator(`.workspace-group[data-workspace="${repoWorkspace.workspace.workspace_id}"] + .worktree-children > .workspace-list > .workspace-group`).count(), 2,
      "existing and newly created branches share their repository workspace");
    assert.equal(await childHeader.locator('.workspace-select[aria-current="true"]').count(), 1, "the created branch is selected");
    assert.equal(staleWorktreeListFinished, false, "the create response displays the branch before the pending list finishes");
    releaseWorktreeList();
    await until(() => staleWorktreeListFinished && freshWorktreeListFinished, "the stale inventory is followed by a fresh one");
    assert.equal(await childHeader.locator(".workspace-branch-tail").textContent(), "browser/sidebar", "a pre-create inventory cannot erase the new branch");
    assert.equal(await childHeader.locator(".workspace-name").textContent(), "Sidebar redesign", "nor the name it was given");
    await page.unroute("**/api/worktree/inventory?*");
    await childHeader.locator(".workspace-select").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename workspace", exact: true }).click();
    const worktreeRename = childHeader.getByRole("textbox", { name: "Workspace name", exact: true });
    assert.equal(await childHeader.locator(".workspace-select").getAttribute("draggable"), "false", "an editing field disables row dragging");
    await worktreeRename.fill("Sidebar renamed");
    await worktreeRename.press("Enter");
    await until(async () => await childHeader.locator(".workspace-name").textContent() === "Sidebar renamed", "the child workspace is renamed in its row title");
    assert.equal(await childHeader.locator(".workspace-select").getAttribute("draggable"), "true", "row dragging returns after editing finishes");
    assert.equal(await childHeader.locator(".workspace-branch-tail").textContent(), "browser/sidebar", "renaming a workspace preserves its actual git branch");
    if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "worktree-branches-sidebar.png") });
    await repoRow.locator(".workspace-select").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open worktree…", exact: true }).click();
    const openWorktree = page.getByRole("dialog", { name: /^Open worktree/ });
    await openWorktree.waitFor();
    const entry = openWorktree.locator(".worktree-row", { hasText: "browser/sidebar" });
    await entry.waitFor();
    assert.equal(await entry.locator(".pill").count(), 1, "the open checkout is marked as open");
    await page.keyboard.press("Escape");
    await openWorktree.waitFor({ state: "detached" });
    console.log("PASS existing and new branches sit under their workspace; creation expands the group and workspace renames preserve the branch");

    const removeInitial = await fetch(`${origin}/api/worktree/remove`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace_id: initialWorktree.workspace_id }),
    });
    assert.equal(removeInitial.status, 200, "the initial owned checkout is removed");
    await initialRow.waitFor({ state: "detached" });
    worktreeWorkspaces.splice(worktreeWorkspaces.indexOf(initialWorktree.workspace_id), 1);

    // The worktree's row sits under its repository's, as herdr packs them.
    // Its menu deletes the checkout: a dirty one is refused in git's words first, then deleted anyway.
    const repoHeader = repoRow;
    await childRow.waitFor();
    assert.equal(await page.locator(".worktree-children").count(), 1, "one group of worktrees, under the repository's row");
    await herdrRpc("pane.report_agent", { pane_id: worktree.pane_id, source: "manual", agent: "codex", state: "idle" });
    await agentRow(worktree.pane_id).waitFor();
    await repoHeader.locator(".workspace-select").click();
    await repoHeader.locator('.workspace-select[aria-current="true"]').waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("ovis:selection") ?? "null")?.pane_id),
      repoWorkspace.root_pane.pane_id, "selecting the parent after its branch returns to the parent's own pane");
    const repoToggle = repoHeader.locator(".workspace-toggle");
    await repoToggle.click();
    await childRow.waitFor({ state: "detached" });
    assert.equal(await repoHeader.evaluate((header) => header.firstElementChild?.classList.contains("workspace-toggle") ?? false), true, "the fold leads the row");
    assert.equal(await repoHeader.locator(".workspace-fold-count").textContent(), "+1");
    assert.equal(await agentRow(worktree.pane_id).isVisible(), true, "folding a worktree group preserves its independent agent");
    await agentRow(worktree.pane_id).locator(".agent-select").click();
    await childHeader.locator('.workspace-select[aria-current="true"]').waitFor();
    assert.equal(await repoToggle.getAttribute("aria-expanded"), "false", "an explicitly selected child remains visible within a folded group");
    await repoToggle.click();
    // reorder is group-aware: the repository's row moves up past the workspace above it with its
    // worktree (herdr moves only the workspace named), and its lone worktree has no sibling to move
    // among, so nothing is sent for it
    const moves: number[] = [];
    await page.route("**/api/workspace/move", async (route) => { moves.push(route.request().postDataJSON().insert_index as number); await route.continue(); });
    const herdrOrder = async () => (await herdrRpc<{ snapshot: { workspaces: { workspace_id: string }[] } }>("session.snapshot", {})).snapshot.workspaces.map((workspace) => workspace.workspace_id);
    const orderBefore = await herdrOrder();
    const repoId = repoWorkspace.workspace.workspace_id;
    const above = orderBefore[orderBefore.indexOf(repoId) - 1]!;
    await repoHeader.locator(".workspace-select").focus();
    await page.keyboard.press("Alt+ArrowUp");
    await until(async () => {
      const order = await herdrOrder();
      return order[order.indexOf(repoId) + 1] === worktree.workspace_id && order.indexOf(above) > order.indexOf(worktree.workspace_id);
    }, "the repository's row and its worktree moved up past the workspace above them");
    const sent = moves.length;
    await childHeader.locator(".workspace-select").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForTimeout(400); // fixed wait: no worktree move may be sent
    assert.equal(moves.length, sent, "a lone worktree has nowhere to move");
    await page.unroute("**/api/workspace/move");
    writeFileSync(join(worktree.path, "unsaved.txt"), "dirty\n");
    await childHeader.locator(".workspace-select").focus();
    await contextMenuKey(page);
    const childMenu = page.getByRole("menu");
    await childMenu.waitFor();
    const childActions = await childMenu.getByRole("menuitem").allTextContents();
    assert.deepEqual(childActions, ["Pin workspace", "New tab with agent…", "Rename workspace", "Earlier sessions…", "Close workspace", "Delete worktree checkout…"], "a worktree workspace's menu");
    await page.keyboard.press("Escape");
    await childMenu.waitFor({ state: "detached" });
    await childHeader.locator(".workspace-select").click({ button: "right" });
    await childMenu.waitFor();
    assert.deepEqual(await childMenu.getByRole("menuitem").allTextContents(), childActions,
      "a linked checkout's keyboard menu and right-click menu have identical actions");
    await page.keyboard.press("Escape");
    await childMenu.waitFor({ state: "detached" });
    await childHeader.locator(".workspace-select").click({ button: "right" });
    await childMenu.getByRole("menuitem", { name: "Pin workspace", exact: true }).click();
    const pinnedCard = page.locator(".workspace-list-pinned");
    await pinnedCard.locator(`.workspace-group[data-workspace="${worktree.workspace_id}"]`).waitFor();
    assert.equal(await page.locator(`.worktree-children .workspace-group[data-workspace="${worktree.workspace_id}"]`).count(), 0, "a pinned worktree leaves its group");
    await pinnedCard.locator(`.workspace-group[data-workspace="${worktree.workspace_id}"] .workspace-select`).click({ button: "right" });
    await childMenu.getByRole("menuitem", { name: "Unpin workspace", exact: true }).click();
    await pinnedCard.waitFor({ state: "detached" });
    await childRow.waitFor();
    await childHeader.locator(".workspace-select").click({ button: "right" });
    await childMenu.waitFor();
    await childMenu.getByRole("menuitem", { name: "Delete worktree checkout…", exact: true }).click();
    const deleteConfirm = page.getByRole("alertdialog");
    await deleteConfirm.waitFor();
    await deleteConfirm.getByRole("button", { name: "Delete", exact: true }).click();
    await deleteConfirm.getByRole("button", { name: "Delete anyway", exact: true }).waitFor();
    assert.equal(await deleteConfirm.locator(".confirm-error").count(), 1, "git's refusal shows in the confirm");
    await deleteConfirm.getByRole("button", { name: "Delete anyway", exact: true }).click();
    await deleteConfirm.waitFor({ state: "detached" });
    await childRow.waitFor({ state: "detached" });
    assert.equal(existsSync(worktree.path), false, "the checkout is gone");
    worktreeWorkspaces.splice(worktreeWorkspaces.indexOf(worktree.workspace_id), 1);
    console.log("PASS a worktree row sits under its repository's row, and its menu deletes the checkout, asking twice for a dirty one");

    // The new pane's terminal takes the focus once it paints, which would close a menu opened before.
    await until(() => painted.has(created.pane_id), "created pane paint");
    await page.locator(`.pane-select[title^="${created.pane_id} —"]`).click();
    await until(async () => (await page.locator(`.pane-select[title^="${created.pane_id} —"]`).getAttribute("aria-current")) === "true", "the created workspace is selected again");
    const openAgentTab = async () => {
      await page.locator(".tab-strip").getByRole("tab", { selected: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "New tab with agent…", exact: true }).click();
    };
    await openAgentTab();
    const tabDialog = page.getByRole("dialog", { name: /^New tab · ovis-test-browser-created/ });
    await tabDialog.waitFor();
    assert.equal(await tabDialog.locator(".new-session-folder").textContent(), join(root, "a", "made-here"), "the folder is the workspace's, shown");
    assert.equal(await tabDialog.getByRole("button", { name: "Browse", exact: true }).count(), 0, "the folder is not asked for");
    const tabNameField = tabDialog.getByLabel("Tab name (optional)", { exact: true });
    await tabNameField.fill("second");
    await page.keyboard.press("ControlOrMeta+Shift+K");
    const paletteOverDialog = page.getByRole("dialog", { name: "Command palette", exact: true });
    await paletteOverDialog.waitFor();
    await page.keyboard.press("Escape");
    await paletteOverDialog.waitFor({ state: "hidden" });
    assert.equal(await tabDialog.isVisible(), true, "Escape on the palette over the dialog closes the palette alone");
    assert.equal(await tabNameField.inputValue(), "second", "the dialog keeps its draft under the palette");
    const tabResponse = page.waitForResponse((response) => response.url().endsWith("/api/tab/create"));
    await tabDialog.getByRole("button", { name: "Start", exact: true }).click();
    const createdTab = await (await tabResponse).json() as WorkspaceCreated;
    assert.equal(createdTab.workspace_id, created.workspace_id, "the tab joins the workspace");
    await tabDialog.waitFor({ state: "hidden" });
    await until(async () => (await page.locator(`.pane-select[title^="${createdTab.pane_id} —"]`).getAttribute("aria-current")) === "true", "the new tab's pane is selected, and the row shows it");
    assert.equal(await page.locator(`.pane-select[title^="${created.pane_id} —"]`).count(), 0, "the workspace stays one row");
    assert.equal(await workspaceGroup(created.workspace_id).locator(".workspace-name").textContent(), "ovis-test-browser-created",
      "opening another tab preserves the workspace name in Spaces");
    assert.equal(await workspaceGroup(created.workspace_id).locator(".workspace-select").count(), 1,
      "all tabs share the workspace's representative row");
    assert.equal(await workspaceGroup(created.workspace_id).locator(".sidebar-tab-heading").count(), 0,
      "tab labels stay in the terminal tab strip");
    const strip = page.locator(".tab-strip");
    await strip.waitFor();
    assert.deepEqual(await strip.getByRole("tab").allTextContents(), ["Tab 1", "second"]);
    assert.equal(await strip.getByRole("tab", { selected: true }).textContent(), "second");
    assert.equal(await strip.locator(".tab-strip-panes").count(), 0, "tab chevrons are removed");
    assert.equal(await strip.locator(".tab-strip-close:visible").count(), 1, "only the open tab shows its close at rest");
    assert.equal(await strip.locator(".tab-strip-menu:visible").count(), 0, "desktop tabs show no menu button at rest");
    const stripMenu = strip.locator(".tab-strip-item.is-active .tab-strip-menu");
    const stripMenuOpacity = () => stripMenu.evaluate((node) => getComputedStyle(node).opacity);
    await strip.hover();
    await stripMenu.waitFor({ state: "visible" });
    await until(async () => await stripMenuOpacity() === "1", "the pointer over the strip reveals the selected tab's actions button");
    assert.equal(await strip.locator(".tab-strip-menu:visible").count(), 1, "only the selected tab shows an actions button");
    assert.equal(await stripMenu.getAttribute("aria-label"), "Actions for second");
    await page.mouse.move(640, 600);
    await stripMenu.waitFor({ state: "hidden" });
    await page.locator(".tab-strip-add").focus();
    await page.keyboard.press("Shift+Tab");
    assert.equal(await strip.getByRole("tab", { selected: true }).evaluate((node) => node === document.activeElement), true, "Shift+Tab from the + lands on the selected tab");
    await stripMenu.waitFor({ state: "visible" });
    await until(async () => await stripMenuOpacity() === "1", "keyboard focus on the selected tab reveals its actions button");
    assert.equal(await strip.locator(".tab-strip-menu:visible").count(), 1, "keyboard focus reveals the selected tab's button alone");
    await strip.getByRole("tab", { name: "Tab 1", exact: true }).click();
    await until(async () => (await page.locator(`.pane-select[title^="${created.pane_id} —"]`).getAttribute("aria-current")) === "true", "the first tab opens its pane again");
    assert.equal(await strip.getByRole("tab", { selected: true }).textContent(), "Tab 1");
    await page.locator(".pane-frame.is-current .xterm-helper-textarea").focus();
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const dialog = document.querySelector(".new-session-modal");
        if (!dialog) return;
        dialog.setAttribute("data-focus-at-open", String(dialog.contains(document.activeElement)));
        observer.disconnect();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    await openAgentTab();
    await tabDialog.waitFor();
    assert.equal(await tabDialog.getAttribute("data-focus-at-open"), "true", "the dialog owns focus before its first paint, not the terminal restored by its menu");
    assert.equal(await tabDialog.getByRole("button", { name: "Start", exact: true }).isDisabled(), false, "a reopened dialog is not left pending");
    await page.keyboard.press("Escape");
    await tabDialog.waitFor({ state: "hidden" });
    await page.route("**/api/agents", (route) => route.fulfill({ json: { agents: [{ kind: "claude", label: "Claude", installed: true }] } }));
    let launchRequests = 0;
    await page.route("**/api/tab/create", (route) => {
      launchRequests++;
      return route.fulfill({ json: {
        workspace_id: created.workspace_id, pane_id: createdTab.pane_id, agent_started: false,
        error: { code: "agent_start_failed", message: "Agent could not start" },
      } satisfies WorkspaceCreated });
    });
    await openAgentTab();
    await tabDialog.getByRole("combobox", { name: "Agent", exact: true }).click();
    await tabDialog.getByRole("option").filter({ hasText: "Claude" }).click();
    await tabDialog.getByRole("button", { name: "Start", exact: true }).click();
    const openTerminal = tabDialog.getByRole("button", { name: "Open Terminal", exact: true });
    await openTerminal.waitFor();
    assert.equal(await tabDialog.getByRole("combobox", { name: "Agent", exact: true }).isDisabled(), true, "a failed launch keeps its created pane available");
    await openTerminal.click();
    await tabDialog.waitFor({ state: "hidden" });
    await until(async () => await strip.getByRole("tab", { selected: true }).textContent() === "second", "Open Terminal selects the pane from the unconfirmed launch");
    assert.equal(launchRequests, 1, "opening the terminal never launches again");
    await strip.getByRole("tab", { name: "Tab 1", exact: true }).click();
    await page.locator(".pane-frame.is-current .xterm-helper-textarea").focus();
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const dialog = document.querySelector(".new-session-modal");
        if (!dialog) return;
        dialog.setAttribute("data-focus-at-open", String(dialog.contains(document.activeElement)));
        observer.disconnect();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    await openAgentTab();
    await tabDialog.waitFor();
    assert.equal(await tabDialog.getAttribute("data-focus-at-open"), "true", "reopening after an agent start failure owns focus before paint");
    assert.equal(await tabDialog.getByRole("combobox", { name: "Agent", exact: true }).isDisabled(), false, "reopening after a failed launch enables the agent picker");
    await page.keyboard.press("Escape");
    await tabDialog.waitFor({ state: "hidden" });
    await page.unroute("**/api/tab/create");
    await page.unroute("**/api/agents");
    await page.evaluate(() => localStorage.removeItem("ovis:new-session-agent"));
    console.log("PASS reopening after a failed agent start owns focus before paint, enables its fields and closes with Escape");
    await page.getByRole("button", { name: "New workspace", exact: true }).click();
    await page.getByRole("dialog", { name: /^New workspace/ }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: /^New workspace/ }).waitFor({ state: "hidden" });
    console.log("PASS a second tab is made from the tab strip, listed over the pane, and opened from it");

    const terminalResponse = page.waitForResponse((response) => response.url().endsWith("/api/tab/create"));
    await page.locator(".tab-strip-add").click();
    const terminalAnswer = await terminalResponse;
    assert.deepEqual(terminalAnswer.request().postDataJSON(), { workspace_id: created.workspace_id, cwd: join(root, "a", "made-here"), label: null, agent: null }, "the + asks for a shell tab in the workspace's folder");
    const terminalTab = await terminalAnswer.json() as WorkspaceCreated;
    assert.equal(terminalTab.workspace_id, created.workspace_id, "the shell tab joins the workspace");
    assert.equal(terminalTab.agent_started, false, "no agent is started");
    await until(async () => (await page.locator(`.pane-select[title^="${terminalTab.pane_id} —"]`).getAttribute("aria-current")) === "true", "the shell tab's pane is selected");
    assert.equal(await page.getByRole("dialog", { name: /^New tab/ }).count(), 0, "the + opens no dialog");
    const terminalTabId = (await sessionSnapshot()).panes.find((pane) => pane.pane_id === terminalTab.pane_id)?.tab_id;
    assert.ok(terminalTabId, "herdr has the shell tab's pane");
    await until(async () => await strip.getByRole("tab", { selected: true }).getAttribute("data-tab-id") === terminalTabId, "the strip selects herdr's shell tab");
    assert.equal(await strip.getByRole("tab").count(), 3, "the strip lists the shell tab");
    await strip.getByRole("tab", { name: "Tab 1", exact: true }).click();
    await until(async () => (await page.locator(`.pane-select[title^="${created.pane_id} —"]`).getAttribute("aria-current")) === "true", "the first tab opens its pane again");
    await herdrRpc("tab.close", { tab_id: terminalTabId });
    await until(async () => (await strip.getByRole("tab").count()) === 2, "the shell tab is gone from the strip");
    console.log("PASS the strip's + opens a shell tab at once, with no dialog");

    // A tab is renamed and closed from the strip, as herdr's prefix+shift+t and prefix+shift+x.
    const tabsInHerdr = async () => (await sessionSnapshot()).tabs.filter((tab) => tab.workspace_id === created.workspace_id).map((tab) => tab.label);
    await strip.getByRole("tab", { name: "Tab 1", exact: true }).dblclick();
    const tabName = strip.getByLabel("Tab name", { exact: true });
    await tabName.waitFor();
    await tabName.fill("  first  ");
    await page.keyboard.press("Enter");
    await until(async () => (await tabsInHerdr()).join() === "first,second", "herdr has the tab's new name, trimmed");
    assert.deepEqual(await strip.getByRole("tab").allTextContents(), ["first", "second"]);
    assert.equal(await workspaceGroup(created.workspace_id).locator(".workspace-name").textContent(), "ovis-test-browser-created",
      "renaming a tab leaves the workspace name unchanged");
    await until(async () => await strip.getByRole("tab", { name: "first", exact: true }).evaluate((tab) => tab === document.activeElement), "the renamed tab has the focus back");
    await page.keyboard.press("F2");
    await tabName.fill("discarded");
    await tabName.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    assert.equal(await tabName.count(), 1, "an IME's Enter does not save the name");
    await page.keyboard.press("Escape");
    await tabName.waitFor({ state: "detached" });
    await page.keyboard.press("F2");
    await tabName.fill("   ");
    await page.keyboard.press("Enter");
    await page.locator(".tab-strip-error").getByText("A tab needs a name.", { exact: true }).waitFor();
    assert.equal(await tabName.count(), 1, "a blank name keeps the field open");
    await page.keyboard.press("Escape");
    await tabName.waitFor({ state: "detached" });
    assert.deepEqual(await strip.getByRole("tab").allTextContents(), ["first", "second"]);
    assert.equal((await tabsInHerdr()).join(), "first,second");
    await strip.getByRole("tab", { name: "second", exact: true }).click({ button: "right" });
    const tabMenu = page.getByRole("menu", { name: "second", exact: true });
    await tabMenu.waitFor();
    assert.equal(await strip.getByRole("tab", { selected: true }).textContent(), "first", "opening another tab's context menu does not select it");
    assert.deepEqual(await tabMenu.getByRole("menuitem").allTextContents(), ["Move tab left", "Move to workspace…", "New tab with agent…", "Rename tab", "Pin tab", "Close tab", "Close other tabs"], "the last tab offers only a move to the left and no close to its right, and a one-pane tab a move to another workspace");
    await tabMenu.getByRole("menuitem", { name: "Rename tab", exact: true }).click();
    await tabName.fill("build");
    await page.keyboard.press("Enter");
    await until(async () => (await tabsInHerdr()).join() === "first,build", "the menu's rename reaches herdr");
    // #4250: an agent row under its workspace (Agents under workspaces) opens its tab's menu by right-click, after the
    // agent's own items, and its Rename tab renames that tab in herdr though another pane was open
    const treeCwd = join(root, "agent-tree"); mkdirSync(treeCwd);
    const treeWorkspace = await workspaceCreate({ cwd: treeCwd, label: "ovis-test-agent-tree" });
    workspaces.push(treeWorkspace.workspace.workspace_id);
    const treePane = treeWorkspace.root_pane.pane_id;
    await herdrRpc("pane.report_agent", { pane_id: treePane, source: "manual", agent: "claude", state: "idle" });
    const treeContext = await appContext(browser, { viewport: { width: 1280, height: 800 } });
    await treeContext.addInitScript(() => {
      localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
      localStorage.setItem("ovis:sidebar-agent-tree", "true");
    });
    const treePage = await treeContext.newPage();
    treePage.on("pageerror", (error) => errors.push(error.message));
    await treePage.goto(`${origin}/?pane=${encodeURIComponent(createdTab.pane_id)}`);
    const treeRow = treePage.locator(`.pcs-sidebar li[data-agent-pane="${treePane}"]`);
    await treeRow.waitFor();
    await treeRow.click({ button: "right" });
    const treeMenu = treePage.locator('[role="menu"]');
    await treeMenu.waitFor();
    const treeItems = await treeMenu.getByRole("menuitem").allTextContents();
    assert.equal(treeItems[0], "Pin agent", "the agent's own items lead its row's menu under the workspace");
    assert.ok(["New tab with agent…", "Rename tab", "Close tab"].every((label) => treeItems.includes(label)), `the tab's items follow them: ${treeItems.join(", ")}`);
    await treeMenu.getByRole("menuitem", { name: "Rename tab", exact: true }).click();
    // the inline field of a tab row, or the dialog of a lone tab whose row is hidden (PaneCanvas.tsx): the tab row's own rename either way
    const treeTabName = treePage.getByLabel("Tab name", { exact: true });
    await treeTabName.waitFor();
    await treeTabName.fill("from the tree");
    await treePage.keyboard.press("Enter");
    await until(async () => (await sessionSnapshot()).tabs.some((tab) => tab.workspace_id === treeWorkspace.workspace.workspace_id && tab.label === "from the tree"), "the tree row's rename reaches herdr");
    await treeContext.close();
    await herdrRpc("pane.focus", { pane_id: createdTab.pane_id });
    const neighbour = await herdrRpc<{ tab: { tab_id: string } }>("tab.create", { workspace_id: created.workspace_id, label: "neighbour", focus: false });
    await until(async () => (await tabsInHerdr()).length === 3, "build has two neighbours");
    const tabPhone = await appContext(browser, { viewport: { width: 700, height: 900 }, isMobile: true, hasTouch: true });
    const tabPhonePage = await tabPhone.newPage();
    const tabPhoneEvidence = evidenceDirectory ? await watchBrowserEvidence(tabPhone, tabPhonePage, "touch-tab-menu") : undefined;
    csp.push(await watchCsp(tabPhonePage));
    tabPhonePage.on("pageerror", (error) => errors.push(error.message));
    await tabPhonePage.goto(`${origin}/?pane=${encodeURIComponent(createdTab.pane_id)}`);
    const phoneStrip = tabPhonePage.locator(".tab-strip");
    await phoneStrip.getByRole("tab", { name: "build", exact: true, selected: true }).waitFor();
    await phoneStrip.getByRole("tab", { name: "neighbour", exact: true }).waitFor();
    assert.equal(await phoneStrip.locator(".tab-strip-close, .tab-strip-panes").count(), 0, "no close button or chevron is rendered");
    assert.equal(await phoneStrip.locator(".tab-strip-menu:visible").count(), 1, "only the open tab has the touch menu button");
    await phoneStrip.getByRole("button", { name: "Actions for build", exact: true }).tap();
    const tabSheet = tabPhonePage.getByRole("menu", { name: "build", exact: true });
    await tabSheet.waitFor();
    const touchTabItems = await tabSheet.getByRole("menuitem").allTextContents();
    assert.deepEqual(touchTabItems.slice(-9), ["Move tab left", "Move tab right", "Move to workspace…", "New tab with agent…", "Rename tab", "Pin tab", "Close tab", "Close other tabs", "Close tabs to the right"], "a tab between siblings offers both adjacent moves and both bulk closes on touch");
    assert.ok(touchTabItems.includes("Rename pane") && !touchTabItems.includes("Close pane"), "the touch menu carries the open pane's actions, less a Close pane Close tab already does");
    await tabPhonePage.keyboard.press("Escape");
    await tabSheet.waitFor({ state: "detached" });
    if (tabPhoneEvidence) await tabPhoneEvidence.finish();
    await tabPhone.close();
    await herdrRpc("tab.close", { tab_id: neighbour.tab.tab_id });
    await until(async () => (await tabsInHerdr()).join() === "first,build", "the extra neighbour is closed again");
    await herdrRpc("pane.report_agent", { pane_id: createdTab.pane_id, source: "manual", agent: "codex", state: "working" });
    await strip.locator('.tab-strip-dot[data-status="working"]').waitFor();
    await strip.getByRole("tab", { name: "build", exact: true }).click({ button: "right" });
    await page.getByRole("menu", { name: "build", exact: true }).getByRole("menuitem", { name: "Close tab", exact: true }).click();
    const closeTabDialog = page.getByRole("alertdialog", { name: "Close tab build?", exact: true });
    await closeTabDialog.waitFor();
    await closeTabDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await closeTabDialog.waitFor({ state: "detached" });
    assert.equal((await tabsInHerdr()).join(), "first,build");
    await herdrRpc("pane.report_agent", { pane_id: createdTab.pane_id, source: "manual", agent: "codex", state: "idle" });
    await strip.locator('.tab-strip-dot[data-status="working"]').waitFor({ state: "detached" });
    await herdrRpc("tab.create", { workspace_id: created.workspace_id, label: "third", focus: false });
    const third = strip.getByRole("tab", { name: "third", exact: true });
    await third.click();
    await until(async () => (await third.getAttribute("aria-selected")) === "true", "the third tab is open");
    // the opened pane's terminal takes the keyboard after the click; the held Delete is for the tab
    await page.waitForFunction(() => document.activeElement === document.querySelector(".pane-frame.is-current .xterm-helper-textarea"));
    await third.focus();
    // A held Delete is one press, and this one is a repeat: the strip takes it and closes nothing. A close would start
    // its request inside the dispatch; the page's next request (health) is reported after it, so its answer ends the wait.
    const closes: string[] = [];
    const noteClose = (request: BrowserRequest) => { if (new URL(request.url()).pathname.endsWith("/tab/close")) closes.push(request.postData() ?? ""); };
    page.on("request", noteClose);
    const taken = await third.evaluate((tab) => !tab.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", repeat: true, bubbles: true, cancelable: true })));
    await page.evaluate(() => fetch("/api/health").then((response) => response.ok));
    page.off("request", noteClose);
    assert.equal(taken, true, "the strip takes the held Delete");
    assert.deepEqual(closes, [], "a held Delete closes no tab");
    assert.equal((await tabsInHerdr()).join(), "first,build,third");
    await third.click({ button: "right" });
    await page.getByRole("menu", { name: "third", exact: true }).getByRole("menuitem", { name: "Close tab", exact: true }).click();
    await until(async () => (await tabsInHerdr()).join() === "first,build", "the menu closed the tab");
    // The close answer can open build before the strip removes third and hands focus to build.
    await third.waitFor({ state: "detached" });
    await until(async () => (await page.locator(`.pane-select[title^="${createdTab.pane_id} —"]`).getAttribute("aria-current")) === "true", "the tab beside the closed one is open");
    await strip.getByRole("tab", { name: "first", exact: true }).click();
    await until(async () => (await page.locator(`.pane-select[title^="${created.pane_id} —"]`).getAttribute("aria-current")) === "true", "the first tab is open");
    // Opening a pane hands the keyboard to its terminal, a moment after the click focused the tab: on a busy
    // runner that came after the focus below and took the ArrowRight. Move on once the terminal has it.
    await page.waitForFunction(() => document.activeElement === document.querySelector(".pane-frame.is-current .xterm-helper-textarea"));
    await strip.getByRole("tab", { name: "first", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await until(async () => await strip.getByRole("tab", { name: "build", exact: true }).evaluate((tab) => tab === document.activeElement), "the arrow moved the focus to the other tab");
    await page.keyboard.press("Delete");
    await until(async () => await strip.getByRole("tab").count() === 1, "the native strip keeps its last tab");
    await until(async () => (await tabsInHerdr()).join() === "first", "herdr closed the tab and kept the other");
    assert.equal(await page.locator(`.pane-select[title^="${created.pane_id} —"]`).getAttribute("aria-current"), "true", "the open pane stays");
    await until(async () => await strip.getByRole("tab", { name: "first", exact: true }).evaluate((tab) => tab === document.activeElement), "the surviving tab receives focus");
    console.log("PASS a tab is renamed by a double-click, F2 and its menu, and closed from its menu and Delete, asking first while its agent works");
    return { created };
  }
}

/** The `main` part's startup prompt, after its composer: a Codex menu's card, and a typed pick answered in the terminal. */
export async function uiStartupPromptFlow(m: UiShared, s: UiSetup, a: UiDesktopPage) {
  const { until } = m;
  const { paneB } = s;
  const { page, composer, selectPane } = a;
  {
    // herdr 0.9.0 reports Codex's first directory-trust menu as idle. Exercise a
    // live, owned PTY menu so the chat controls cannot depend on a blocked badge.
    await selectPane(paneB);
    const paintStartupMenu = async (): Promise<void> => {
      await herdrRpc("pane.send_text", {
        pane_id: paneB,
        text: "printf '\\033[2J\\033[HDo you trust the contents of this directory?\\n\\n› 1. Yes, continue\\n  2. No, quit\\n\\n  Press enter to continue\\n'; read -r qa_answer",
      });
      await herdrRpc("pane.send_keys", { pane_id: paneB, keys: ["Enter"] });
      await until(async () => {
        const result = await herdrRpc<{ read: { text: string } }>("pane.read", {
          pane_id: paneB, source: "visible", format: "text",
        });
        return result.read.text.includes("Press enter to continue");
      }, "startup menu painted");
    };
    await paintStartupMenu();
    await herdrRpc("pane.report_agent", { pane_id: paneB, source: "manual", agent: "codex", state: "idle" });
    await page.locator('.composer-status[data-status="idle"]').waitFor();
    const startupPrompt = page.locator(".prompt-card");
    await startupPrompt.getByRole("button", { name: "1. Yes, continue", exact: true }).waitFor();
    assert.deepEqual(await startupPrompt.evaluate((node) => ({
      inTranscript: node.closest(".chat-view") !== null,
      next: node.parentElement?.nextElementSibling?.classList.contains("composer") ?? false,
      over: node.getBoundingClientRect().bottom <= document.querySelector(".composer-surface")!.getBoundingClientRect().top,
    })), { inTranscript: false, next: true, over: true });
    assert.equal(await page.locator('.composer-status[data-status="idle"]').count(), 1);
    assert.equal(await page.locator(".chat-empty").count(), 0);
    await startupPrompt.getByRole("button", { name: "1. Yes, continue", exact: true }).click();
    await startupPrompt.waitFor({ state: "hidden" });
    console.log("PASS startup prompt appears and accepts an answer while the agent status is idle");

    // A pick typed in the composer waits in the card for Confirm. Answered in the terminal
    // instead, it must not come back when the same menu (the same prompt id) is asked again.
    await paintStartupMenu();
    await startupPrompt.getByRole("button", { name: "1. Yes, continue", exact: true }).waitFor();
    await composer.fill("1");
    await composer.press("Enter");
    await startupPrompt.locator(".prompt-card-confirm").waitFor();
    await herdrRpc("pane.send_keys", { pane_id: paneB, keys: ["Enter"] });
    await startupPrompt.waitFor({ state: "hidden" });
    await paintStartupMenu();
    await startupPrompt.getByRole("button", { name: "1. Yes, continue", exact: true }).waitFor();
    await page.waitForTimeout(500); // fixed wait: no Confirm may appear on the startup menu
    assert.equal(await startupPrompt.locator(".prompt-card-confirm").count(), 0);
    await startupPrompt.getByRole("button", { name: "1. Yes, continue", exact: true }).click();
    await startupPrompt.waitFor({ state: "hidden" });
    console.log("PASS a typed pick answered in the terminal does not wait on the same menu asked again");
  }
}

/**
 * The `queue` part's end, after its composer: Claude's suggestion on the composer's recorder workspace, Send now beside
 * it, and a row dragged beside the open pane. The recorder's workspace is closed here.
 */
export async function uiSuggestionFlow(m: UiShared, s: UiSetup, a: UiDesktopPage, b: UiComposerQueue) {
  const { releases, until, workspaces } = m;
  const { paneB, paneA } = s;
  const { page, composer, pendingReady, selectPane } = a;
  const { pendingPane, reportPending, pendingRows, pendingScreen, pendingWorkspace, pendingBytes } = b;
  {
    // Keep both reads and the send on the verified Claude recorder, including the delayed reply from before Enter.
    const rule = "─".repeat(40);
    const paintSuggestion = (suggestion: string) => writeFileSync(pendingScreen, `${rule}\r\n❯ \u001b[2m${suggestion}\u001b[0m\r\n${rule}\r\n`);
    await selectPane(pendingPane);
    await composer.fill("");
    await reportPending("idle");
    const beforeSuggestion = pendingBytes();
    paintSuggestion("run the tests");
    await until(async () => await composer.getAttribute("placeholder") === "run the tests", "suggestion as placeholder");
    await composer.focus();
    await page.keyboard.press("Tab");
    assert.equal(await composer.inputValue(), "run the tests", "Tab takes the suggestion");
    let readBeforeSend = false;
    // drained before it goes: with nothing else routed on this part's page, a read it still held would be let through
    // and its late answer refused (scripts/drained-route.ts)
    const unrouteHeldRead = await routeDrained(page, `**/api/pane/prompt?pane_id=${encodeURIComponent(pendingPane)}`, async (route) => {
      const response = await route.fetch();
      readBeforeSend = true;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.fulfill({ response });
    });
    await until(async () => readBeforeSend, "a prompt read in flight");
    await composer.press("Enter");
    await until(async () => await composer.getAttribute("placeholder") !== "run the tests", "a send drops the suggestion");
    await until(async () => await composer.inputValue() === "", "the sent box clears");
    await until(() => pendingBytes() === beforeSuggestion + "\u001b[200~run the tests\u001b[201~\r", "the suggestion reached Claude once");
    for (let check = 0; check < 16; check++) {
      assert.notEqual(await composer.getAttribute("placeholder"), "run the tests", "a read from before the send does not bring the suggestion back");
      await page.waitForTimeout(150);
    }
    await unrouteHeldRead();
    paintSuggestion("run the tests");
    await until(async () => await composer.getAttribute("placeholder") === "run the tests", "the same suggestion again");
    await herdrRpc("pane.report_agent", { pane_id: paneB, source: "manual", agent: "claude", state: "idle" });
    const unrouteOtherPane = await routeDrained(page, `**/api/pane/prompt?pane_id=${encodeURIComponent(paneB)}`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    });
    await selectPane(paneB);
    for (let check = 0; check < 8; check++) {
      assert.notEqual(await composer.getAttribute("placeholder"), "run the tests", "another pane's suggestion never shows");
      await page.waitForTimeout(150);
    }
    await unrouteOtherPane();
    await herdrRpc("pane.send_keys", { pane_id: pendingPane, keys: ["Enter"] });
    console.log("PASS Claude's suggestion fills the composer with Tab, returns after a send, and stays with its pane");

    await selectPane(pendingPane);
    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(page, "Chat");
    await page.getByRole("switch", { name: "Send queued messages automatically", exact: true }).uncheck();
    await page.getByRole("button", { name: "Close settings", exact: true }).click();
    await reportPending("working");
    await page.locator('.composer-status[data-status="working"]').waitFor();
    await pendingReady(pendingPane);
    await composer.fill("# queued before the suggestion");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await until(async () => await pendingRows.count() === 1, "suggestion test pending input accepted");
    // Explicit hold keeps the suggestion beside a server-owned item without dispatching it.
    // Navigation preserves its held state and the same PC connection's recovery actions.
    await selectPane(paneA); await selectPane(pendingPane);
    await page.locator('.pending-message[data-state="held"]').waitFor();
    await pendingReady(pendingPane);
    await reportPending("idle");
    await page.locator('.composer-status:not([data-status="working"])').waitFor();
    paintSuggestion("check the diff");
    await until(async () => await composer.getAttribute("placeholder") === "check the diff", "suggestion beside a pending message");
    let releasePromptReads!: () => void;
    const promptReadsHeld = new Promise<void>((resolve) => { releasePromptReads = resolve; });
    releases.push(releasePromptReads);
    await page.route(`**/api/pane/prompt?pane_id=${encodeURIComponent(pendingPane)}`, async (route) => {
      await promptReadsHeld;
      await route.continue().catch(() => {});
    });
    await pendingRows.getByRole("button", { name: /^Send now:/ }).click();
    await until(async () => await composer.getAttribute("placeholder") !== "check the diff", "the suggestion goes with the Send now, not with a later read");
    releasePromptReads();
    await pendingRows.waitFor({ state: "hidden" });
    await page.unroute(`**/api/pane/prompt?pane_id=${encodeURIComponent(pendingPane)}`);
    await herdrRpc("pane.send_text", { pane_id: pendingPane, text: "\u0003" });
    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(page, "Chat");
    await page.getByRole("switch", { name: "Send queued messages automatically", exact: true }).check();
    await page.getByRole("button", { name: "Close settings", exact: true }).click();
    await workspaceClose(pendingWorkspace.workspace.workspace_id);
    workspaces.splice(workspaces.indexOf(pendingWorkspace.workspace.workspace_id), 1);
    await selectPane(paneA);
    console.log("PASS Send now on a server-owned pending message drops Claude's suggestion");

    {
      await selectPane(paneA);
      // The drag goes in steps, each waited on, as split-view-regression.ts drags. One dragTo jumps
      // from the row to the drop point in a single move and drops at once: the drop then rests on the
      // one dragover sent as the drag starts, and nothing checks that the page took it (on a busy
      // runner it left no split). Here the row crosses the native drag threshold, App shows its guide
      // (it saw the dragstart), the area is measured after that, and the drop waits for a dragover on
      // the drop point to take the pane for the right half.
      const area = page.locator(".pane-split");
      const source = page.locator(`.pane-select[title^="${paneB} —"]`);
      await source.scrollIntoViewIfNeeded();
      const from = (await source.boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 4, { steps: 2 });
      await page.waitForFunction(() => document.querySelector(".split-drop")?.classList.contains("is-visible") === true);
      const box = (await area.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 8 });
      // crossing the transcript's children can end on a dragenter alone: a move on the same element sends the dragover
      await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2);
      await page.waitForFunction(() => {
        const guide = document.querySelector(".split-drop");
        return guide?.classList.contains("is-visible") === true && guide.getAttribute("data-edge") === "right";
      });
      await page.mouse.up();
      await until(async () => await page.locator(".pane-slot").count() === 2, "two halves after the drop");
      const half = (side: string) => page.locator(`.pane-slot[data-side="${side}"]`);
      await half("left").locator(`.pane-frame[data-layout-pane="${paneA}"]`).getByRole("log").waitFor();
      await half("right").locator(`.pane-frame[data-layout-pane="${paneB}"]`).getByRole("log").waitFor();
      assert.equal(await half("right").evaluate((slot) => slot.classList.contains("is-active")), true, "the dropped pane's half is active");
      assert.equal(await page.locator(".pane-select[aria-current=\"true\"]").getAttribute("title").then((title) => title?.startsWith(`${paneB} —`)), true, "and its pane is the selected one");
      const [left, right] = await Promise.all([half("left").boundingBox(), half("right").boundingBox()]);
      assert.ok(left && right && Math.abs(left.width - right.width) <= 2 && left.x + left.width <= right.x + 1, "the halves share the pane area side by side");
      await half("left").locator(".terminal-host").click({ position: { x: 40, y: 40 } });
      await until(async () => await half("left").evaluate((slot) => slot.classList.contains("is-active")), "a press makes the left half active");
      await page.locator(".conn.conn-live").waitFor();
      await half("left").locator(`.pane-frame[data-layout-pane="${paneA}"]`).getByRole("log").waitFor();
      await half("right").locator(`.pane-frame[data-layout-pane="${paneB}"]`).getByRole("log").waitFor();
      assert.match(await page.evaluate(() => sessionStorage.getItem("ovis:split") ?? ""), /"active":"a"/, "the split is kept for a reload");
      await half("right").getByRole("button", { name: "Close this half", exact: true }).click();
      await until(async () => await page.locator(".pane-slot").count() === 1, "one pane after closing a half");
      assert.equal(await page.evaluate(() => sessionStorage.getItem("ovis:split")), null);
      await page.locator(`.pane-frame[data-layout-pane="${paneA}"]`).getByRole("log").waitFor();
    }
    console.log("PASS a dragged row opens its pane beside the open one; a press switches the active half; a half closes");
  }
}

/**
 * The `uploads` part's end, after its workspaces: the phone pages, with paneA and paneB agents, then the close of the
 * workspace its folder check made (`w`).
 */
export async function uiPhonesFlow(m: UiShared, s: UiSetup, a: UiDesktopPage, w: { created: WorkspaceCreated }) {
  const { until, workspaces, errors, evidenceDirectory, watchBrowserEvidence, csp, NO_SEND_WAIT_MS } = m;
  const { origin, paneB, paneA, browser } = s;
  const { page, planned, pageEvidence } = a;
  const { created } = w;
  {
    const mobile = await appContext(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await mobile.addInitScript(() => {
      Storage.prototype.getItem = () => { throw new DOMException("Storage unavailable", "SecurityError"); };
    });
    const mobilePage = await mobile.newPage();
    const mobileEvidence = evidenceDirectory ? await watchBrowserEvidence(mobile, mobilePage, "mobile-storage-unavailable") : undefined;
    csp.push(await watchCsp(mobilePage));
    mobilePage.on("pageerror", (error) => errors.push(error.message));
    await mobilePage.goto(`${origin}/?pane=${encodeURIComponent(paneB)}`);
    await mobilePage.locator(".conn-live").waitFor();
    const tapHighlight = await mobilePage.locator(".app-header .lens-toggle").evaluate((node) => getComputedStyle(node).getPropertyValue("-webkit-tap-highlight-color"));
    assert.equal(tapHighlight, "rgba(0, 0, 0, 0)", "native tap overlays do not obscure selection");
    await openLens(mobilePage, "chat");
    await mobilePage.getByRole("textbox", { name: "Message", exact: true }).fill("mobile draft");
    await mobilePage.locator(".chat-terminal-fallback").waitFor();
    assert.equal(await mobilePage.locator(".chat-terminal-fallback").getAttribute("open"), null, "missing native history is labeled, not presented as broken chat");
    assert.equal(await mobilePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await mobilePage.evaluate(() => document.documentElement.setAttribute("data-keyboard", ""));
    assert.equal(await mobilePage.getByRole("button", { name: "Report a problem", exact: true }).count(), 0, "no report action on a phone");
    assert.equal(await mobilePage.getByRole("button", { name: "Hide keyboard", exact: true }).count(), 0, "no keyboard button on a phone");
    await mobilePage.evaluate(() => document.documentElement.removeAttribute("data-keyboard"));
    assert.equal(errors.length, 0, errors.join("\n"));
    assertCspClean(csp, "the chat, the composer and the phone views load with no CSP violation");
    console.log("PASS mobile composer with unavailable storage and no horizontal overflow");

    const planPhone = await appContext(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await planPhone.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "chat" })));
    const phone = await planPhone.newPage();
    phone.on("pageerror", (error) => errors.push(error.message));
    // the phone's machine events come over its terminal socket, which a route cannot reach: its
    // frames carry the plan too, or the next pushed roster takes the chip away
    await planPhone.addInitScript(rewriteMachinesFrames);
    await planPhone.addInitScript(([pane, plan]) => {
      (window as unknown as { __rewriteMachinesFrame?: (data: string) => string }).__rewriteMachinesFrame = (data) => {
        let payload: { type?: string; machines?: { snapshot?: { panes: { pane_id: string }[] } }[] };
        try { payload = JSON.parse(data); } catch { return data; }
        if (payload.type !== "machines") return data;
        for (const machine of payload.machines ?? []) for (const p of machine.snapshot?.panes ?? []) if (p.pane_id === pane) Object.assign(p, { plan });
        return JSON.stringify(payload);
      };
    }, [paneA, { done: 1, total: 4, current: "Writing the parser" }] as const);
    const unroutePhonePlanned = await planned(phone, { events: true });
    await phone.goto(`${origin}/?pane=${encodeURIComponent(paneA)}`);
    await phone.locator(".conn-live").waitFor();
    const phonePlan = phone.getByRole("button", { name: /^Plan: 1 of 4 done/ });
    await phonePlan.waitFor();
    const card = (await phone.locator(".composer-surface").first().boundingBox())!;
    const counted = (await phonePlan.boundingBox())!;
    assert.ok(counted.x >= card.x && counted.x + counted.width <= card.x + card.width, "the plan's chip fits a phone's card");
    assert.equal((await phonePlan.locator(".bg-tasks-plan").textContent())?.trim(), "1/4", "a phone keeps the count");
    await phonePlan.tap();
    const phoneList = phone.getByRole("dialog", { name: /^Plan/ });
    await until(async () => await phoneList.locator(".bg-step").count() === 4, "the plan on a phone");
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.UI_EVIDENCE_DIR) await phone.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "plan-phone.png") });
    await phonePlan.tap();
    await phoneList.waitFor({ state: "detached" });
    await unroutePhonePlanned();
    await planPhone.close();
    assert.deepEqual(errors, []);
    console.log("PASS a phone opens the plan from the composer's chip, which keeps its count on the card");

    const typing = (target: typeof mobilePage) => target.evaluate(() => document.activeElement?.matches("textarea, input, [contenteditable]") ?? false);
    await mobilePage.getByRole("textbox", { name: "Message", exact: true }).blur();
    await mobilePage.locator('button[aria-controls="workspace-drawer"]').click();
    await mobilePage.locator(`.pane-select[title^="${paneA} —"]`).click();
    await mobilePage.getByRole("textbox", { name: "Message", exact: true }).waitFor();
    await mobilePage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await mobilePage.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: a picked pane may not take the keyboard
    assert.equal(await typing(mobilePage), false, "a pane picked on a phone does not take the keyboard");
    await openLens(mobilePage, "terminal");
    await mobilePage.waitForTimeout(NO_SEND_WAIT_MS); // fixed wait: switching the lens may not take the keyboard
    assert.equal(await typing(mobilePage), false, "nor does switching its lens");
    await openLens(mobilePage, "chat");
    await mobilePage.getByRole("textbox", { name: "Message", exact: true }).tap();
    await until(() => typing(mobilePage), "a tap on the message box takes the keyboard");
    await mobilePage.getByRole("textbox", { name: "Message", exact: true }).blur();
    await mobilePage.locator('button[aria-controls="workspace-drawer"]').click();
    assert.equal(await mobilePage.locator(".agents-sidebar .agent-section-toggle").getAttribute("aria-expanded"), "false", "a phone's drawer opens with Agents folded");
    await mobilePage.locator(`.pane-select[title^="${paneB} —"]`).click();
    await mobilePage.getByRole("textbox", { name: "Message", exact: true }).waitFor();
    console.log("PASS a pane picked on a phone waits for a tap before raising the keyboard");

    await mobilePage.evaluate(() => { (window as unknown as { escapes: number }).escapes = 0; window.addEventListener("keydown", (e) => { if (e.key === "Escape") (window as unknown as { escapes: number }).escapes++; }); });
    await mobilePage.locator('button[aria-controls="workspace-drawer"]').click();
    await mobilePage.locator("#workspace-drawer.is-open").waitFor();
    await mobilePage.getByRole("textbox", { name: "Message", exact: true }).focus();
    await mobilePage.keyboard.press("Escape");
    await mobilePage.locator("#workspace-drawer.is-open").waitFor({ state: "detached" });
    assert.equal(await mobilePage.evaluate(() => (window as unknown as { escapes: number }).escapes), 0, "Escape that closes the drawer does not reach the page");
    console.log("PASS Escape closes a phone's drawer and goes no further");

    const promptRoute = `**/api/pane/prompt?pane_id=${encodeURIComponent(paneB)}`;
    const suggest = { json: { prompt: null, suggestion: "run the tests" } };
    const mobileComposer = mobilePage.getByRole("textbox", { name: "Message", exact: true });
    await mobilePage.route(promptRoute, (route) => route.fulfill(suggest));
    await mobileComposer.fill("");
    await until(async () => await mobileComposer.getAttribute("placeholder") === "run the tests", "a phone shows the suggestion as the placeholder");
    assert.equal(await mobilePage.locator(".voice-mic").count(), 0, "a phone's chat has no mic until Settings asks for it");
    assert.equal(await mobilePage.getByTitle("Use the suggestion", { exact: true }).count(), 0, "a phone shows no suggestion chip by default");
    await mobilePage.goto(`${origin}/?pane=${encodeURIComponent(paneB)}&settings=chat`);
    const suggestion = mobilePage.getByRole("button", { name: "Suggestion", exact: true });
    await suggestion.click();
    await until(async () => await suggestion.getAttribute("aria-pressed") === "true", "the Suggestion chip is pressed");
    await mobilePage.getByRole("button", { name: "Close settings", exact: true }).click();
    await mobileComposer.fill("");
    await mobilePage.getByTitle("Use the suggestion", { exact: true }).click();
    assert.equal(await mobileComposer.inputValue(), "run the tests", "the chip puts the suggestion in the box");
    await mobilePage.unroute(promptRoute);
    try { await mobileEvidence?.finish(); } finally { await mobile.close(); }
    assert.equal(errors.length, 0, errors.join("\n"));
    assertCspClean(csp, "the suggestion chip loads with no CSP violation");
    console.log("PASS a phone offers Claude's suggestion as a chip once Settings turns it on");

    // Local access is automatic, so it must not offer a sign-out action that cannot lock the app.
    assert.equal(await page.getByRole("button", { name: "Sign out", exact: true }).count(), 0);
    await page.locator(`.pane-select[title^="${created.pane_id} —"]`).click();
    const selectedRow = page.locator(".pane-item.is-selected .pane-select");
    await page.mouse.move(640, 400);
    assert.equal(await page.locator(".pane-item.is-selected .row-menu-toggle").isVisible(), false, "a desktop draws no row ⋯ at rest");
    await selectedRow.hover();
    assert.equal(await page.locator(".pane-item.is-selected .row-menu-toggle").isVisible(), true, "the row's ⋯ shows under the pointer");
    await page.mouse.move(640, 400);
    await selectedRow.focus();
    await contextMenuKey(page);
    const rowMenu = page.getByRole("menu");
    await rowMenu.waitFor();
    const rowActions = await rowMenu.getByRole("menuitem").allTextContents();
    assert.deepEqual(rowActions, ["Pin workspace", "New tab with agent…", "Rename workspace", "Earlier sessions…", "Close workspace"], "the workspace menu keeps workspace scope");
    await page.keyboard.press("Escape");
    await rowMenu.waitFor({ state: "detached" });
    assert.equal(await selectedRow.evaluate((row) => document.activeElement === row), true, "Escape returns focus to the row");
    await selectedRow.click({ button: "right" });
    await rowMenu.waitFor();
    assert.equal(await page.locator(".pane-item.is-selected .row-menu-toggle").getAttribute("aria-expanded"), "true", "a right-click opens the row's own menu");
    assert.deepEqual(await rowMenu.getByRole("menuitem").allTextContents(), rowActions, "both workspace menu entry points have identical actions and order");
    await until(async () => await page.evaluate(() => document.activeElement?.getAttribute("role") === "menuitem"), "the menu takes the focus");
    await page.keyboard.press("Escape");
    await rowMenu.waitFor({ state: "detached" });
    assert.equal(await selectedRow.evaluate((row) => document.activeElement === row), true, "Escape after a right-click returns focus to the row");
    await contextMenuKey(page);
    await rowMenu.getByRole("menuitem", { name: "Close workspace", exact: true }).click();
    const confirmClose = page.getByRole("alertdialog");
    await confirmClose.waitFor();
    await until(async () => await page.evaluate(() => document.activeElement?.textContent === "Cancel"), "the confirm starts on Cancel");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Close", "Tab moves to the confirm's action");
    await page.keyboard.press("Escape");
    await confirmClose.waitFor({ state: "detached" });
    assert.equal(await selectedRow.evaluate((row) => document.activeElement === row), true, "cancelling the confirm returns focus to the row");
    await contextMenuKey(page);
    await rowMenu.getByRole("menuitem", { name: "Close workspace", exact: true }).click();
    await confirmClose.waitFor();
    await confirmClose.getByRole("button", { name: "Close", exact: true }).click();
    workspaces.splice(workspaces.indexOf(created.workspace_id), 1);
    await until(async () => {
      const selected = JSON.parse(await page.evaluate(() => sessionStorage.getItem("ovis:selection") ?? "null"));
      return selected?.pane_id && selected.pane_id !== created.pane_id;
    }, "closed pane selection recovered");
    // the pane selected in its place must not take the keyboard: a phone would raise it over
    // the drawer, in the way of closing the next pane.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => document.activeElement?.matches("textarea, input, [contenteditable]") ?? false), false,
      "a pane selected after a close must not focus its input");
    await page.locator(".pane-item.is-selected .pane-select").click();
    await until(async () => await page.evaluate(() => document.activeElement?.matches("textarea, input, [contenteditable]") ?? false),
      "picking the auto-selected pane focuses its input");
    await page.evaluate(() => sessionStorage.setItem("ovis:selection", JSON.stringify({ machine_id: "local", pane_id: "obsolete-pane" })));
    await page.reload();
    await until(async () => {
      const selected = JSON.parse(await page.evaluate(() => sessionStorage.getItem("ovis:selection") ?? "null"));
      return selected?.pane_id && selected.pane_id !== "obsolete-pane";
    }, "obsolete saved selection recovered");
    console.log("PASS closed and obsolete saved panes recover their selection");
    assertCspClean(csp, "the desktop shell, the file viewer and the pane close load with no CSP violation");
    if (pageEvidence) await pageEvidence.finish();
    await page.close();
  }
}

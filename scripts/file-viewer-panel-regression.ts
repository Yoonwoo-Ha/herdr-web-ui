/**
 * The panel part of scripts/file-viewer-regression.ts, run from it after the reader: the files panel and its
 * widths, the reader beside a pane, other workspaces' files and the virtual rows. `a` is what the reader part left.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { workspaceCreate, workspaceClose } from "../apps/host/herdr/client.ts";
import { drawsNoDroplet } from "./draws-no-droplet.ts";
import { sheetEntryLeft, sheetsSettled } from "./sheets-settled.ts";
import type { FileViewerShared } from "./file-viewer-regression.ts";
import type { FileViewerReader } from "./file-viewer-reader-regression.ts";

export async function fileViewerPanel(m: FileViewerShared, a: FileViewerReader) {
  const { transcriptLink, pageStateOn, root, openFiles, unmarked, reloadFollowingEnd, activateWithPaneDiagnostic,
    activateInTranscript, targetSource, fileAction, withoutWorker, markdownPath, markdownSource } = m;
  const { preview, filesDialog, panel, page, notesLink, videoLink, pane, sidePane, origin, errors, viewerWait, frozen, browser } = a;
  if (m.units.firstVisit) {
    await preview.waitFor({ state: "detached" });
    await filesDialog.waitFor();
    await filesDialog.getByRole("button", { name: /notes\.txt/ }).click();
    await filesDialog.waitFor({ state: "detached" });
    await panel.getByText("File preview history regression", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "Close file", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => history.state?.["ovis:file-preview"]), undefined, "Close file consumes the entry of a file opened from Files");
    console.log("PASS from 980px a file opened from the Files dialog shows in the panel and the dialog closes");

    for (const [label, content] of [["extensionless", "Extensionless text"], ["unknown text", "Unknown extension text"]] as const) {
      const link = transcriptLink(page, page.getByRole("button", { name: label, exact: true }));
      // Focus and activate in the same task, before the chat can move or unmount the row.
      await link.evaluate((button: HTMLButtonElement) => { button.focus(); button.click(); });
      await panel.getByText(content, { exact: true }).waitFor();
      assert.equal(await page.locator(".modal.file-viewer").count(), 0, "real text metadata corrects an unknown-extension popup guess");
      await panel.getByRole("button", { name: "Close file", exact: true }).click();
      await panel.waitFor({ state: "detached" });
      assert.equal(await link.evaluate((button) => document.activeElement === button), true, `Close file returns the focus to the ${label} link that opened the file`);
    }
    await page.getByRole("button", { name: "dotted folder", exact: true }).click();
    const folderPopup = page.locator(".modal.file-viewer");
    await folderPopup.getByRole("button", { name: /inside\.txt/ }).waitFor();
    assert.equal(await panel.count(), 0, "a 404 directory listing corrects a text-extension panel guess");
    await folderPopup.getByRole("button", { name: /inside\.txt/ }).click();
    const insidePopup = page.getByRole("dialog", { name: "inside.txt", exact: true });
    await insidePopup.getByText("Chosen inside the popup", { exact: true }).waitFor();
    await page.reload();
    await insidePopup.getByText("Chosen inside the popup", { exact: true }).waitFor();
    assert.equal(await panel.count(), 0, "choosing text inside a popup keeps the popup across reload");
    await insidePopup.getByRole("button", { name: "Close file", exact: true }).click().catch(pageStateOn(page, "Close file on the popup chosen inside the folder, after reload", "Close file"));
    await insidePopup.waitFor({ state: "detached" });
    console.log("PASS late metadata corrects extensionless text and a dotted directory; choosing a file inside keeps the presentation");

    await notesLink.press("Enter");
    await panel.getByText("File preview history regression", { exact: true }).waitFor();
    await page.evaluate(() => {
      localStorage.setItem("ovis:sidebar-width", "520");
      localStorage.setItem("ovis:file-panel-width", "900");
    });
    await page.reload();
    await panel.getByText("File preview history regression", { exact: true }).waitFor();
    const showSidebar = page.getByRole("button", { name: "Show workspace list", exact: true });
    if (await showSidebar.count()) await showSidebar.click();
    for (const width of [1280, 981, 980]) {
      await page.setViewportSize({ width, height: 800 });
      if (width === 980) {
        await page.reload();
        await panel.getByText("File preview history regression", { exact: true }).waitFor();
      }
      const geometry = await page.evaluate(() => ({
        pane: document.querySelector(".pane-column")?.getBoundingClientRect().width ?? 0,
        panelRight: document.querySelector(".file-panel")?.getBoundingClientRect().right ?? Infinity,
        sidebar: document.querySelector(".sidebar")?.getBoundingClientRect().width ?? 0,
        viewport: window.innerWidth,
      }));
      assert.equal(geometry.sidebar, Math.min(520, width / 2), "the sidebar is expanded at its maximum");
      assert.ok(geometry.pane >= 320, `a maximum sidebar and panel leave a 320px pane: ${JSON.stringify(geometry)}`);
      assert.ok(geometry.panelRight <= geometry.viewport, `the panel stays inside the viewport: ${JSON.stringify(geometry)}`);
      const separator = panel.getByRole("separator", { name: "Resize file panel", exact: true });
      await separator.focus();
      await page.keyboard.press("End");
      await page.waitForFunction(() => {
        const panel = document.querySelector(".file-panel");
        const edge = panel?.querySelector("[role='separator']");
        return edge?.getAttribute("aria-valuemax") === String(Math.floor(panel?.getBoundingClientRect().width ?? 0));
      });
      assert.equal(Number(await separator.getAttribute("aria-valuemin")), Math.min(320, Math.floor(width - geometry.sidebar - 320)));
      assert.ok(Number(await separator.getAttribute("aria-valuenow")) <= Number(await separator.getAttribute("aria-valuemax")), "fractional layout widths never exceed the integer ARIA maximum");
      if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `file-panel-maxima-${width}.png`) });
    }
    await panel.getByRole("button", { name: "Close file", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    await page.evaluate(() => {
      localStorage.removeItem("ovis:sidebar-width");
      localStorage.removeItem("ovis:file-panel-width");
    });
    await page.reload();
    await videoLink.waitFor();
    console.log("PASS remembered width maxima at 1280px and 980px preserve a 320px pane, keep the panel onscreen, and match the resizer limits");

    const other = await workspaceCreate({ cwd: root, label: "ovis-test-file-back-other" });
    m.otherWorkspace = other.workspace.workspace_id;
    const otherPane = other.root_pane.pane_id;
    const selectedPane = () => page.evaluate(() => new URLSearchParams(location.search).get("pane"));
    const rowOf = (paneId: string) => page.locator(`.workspace-select[data-pane=${JSON.stringify(paneId)}]`);
    if (await showSidebar.count()) await showSidebar.click();
    await rowOf(otherPane).waitFor();
    await notesLink.press("Enter");
    await panel.getByText("File preview history regression", { exact: true }).waitFor();
    const openLength = await page.evaluate(() => history.length);
    await rowOf(otherPane).click();
    await page.waitForFunction((paneId) => new URLSearchParams(location.search).get("pane") === paneId, otherPane);
    await panel.waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
    assert.equal(await panel.count(), 0, "selecting another pane closes the file open beside the first");
    assert.equal(await page.evaluate(() => history.length), openLength, "the move takes the file's entry over: no entry is pushed");
    assert.equal(await page.evaluate(() => history.state?.["ovis:file-preview"]), undefined, "the other pane's entry holds no file");
    assert.equal(new URL(page.url()).searchParams.has("file"), false, "the other pane's address names no file");
    await page.goBack();
    await page.waitForFunction((paneId) => new URLSearchParams(location.search).get("pane") === paneId, pane);
    assert.equal(await panel.count(), 0, "Back returns to the first pane without the file");
    assert.equal(await page.evaluate(() => history.state?.["ovis:file-preview"]), undefined, "Back lands on no file entry");
    assert.equal(new URL(page.url()).searchParams.has("file"), false, "the first pane's address names no file either");
    console.log("PASS selecting another pane closes the panel and takes its entry over; Back returns to the pane without the file");
    await rowOf(otherPane).click();
    await page.waitForFunction((paneId) => new URLSearchParams(location.search).get("pane") === paneId, otherPane);
    await rowOf(pane).click();
    await page.waitForFunction((paneId) => new URLSearchParams(location.search).get("pane") === paneId, pane);
    await videoLink.waitFor();

    await openFiles(page);
    await filesDialog.getByRole("button", { name: "Changes", exact: true }).click();
    const beforeMediaDiff = await page.evaluate(() => history.state);
    await filesDialog.locator(".repo-change").filter({ hasText: "preview.webm" }).click();
    const mediaDiff = page.locator(".repo-diff-viewer");
    await mediaDiff.waitFor();
    await mediaDiff.getByRole("button", { name: "Open file", exact: true }).click();
    await page.locator(".modal.file-viewer video").waitFor();
    assert.equal(await mediaDiff.count(), 1, "wide media popup keeps the diff beneath it");
    assert.equal(await panel.count(), 0, "wide media handoff does not dock");
    await preview.getByRole("button", { name: "Close file", exact: true }).click();
    await preview.waitFor({ state: "detached" });
    await mediaDiff.getByRole("button", { name: "Open file", exact: true }).click();
    await page.locator(".modal.file-viewer video").waitFor();
    await preview.getByRole("button", { name: "Show beside the pane", exact: true }).click();
    await panel.locator("video").waitFor();
    await mediaDiff.waitFor({ state: "detached" });
    await filesDialog.waitFor({ state: "detached" });
    await panel.getByRole("button", { name: "Close file", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    assert.deepEqual(unmarked(await page.evaluate(() => history.state)), unmarked(beforeMediaDiff), "moving a stacked popup to the panel hands off the diff entry; one Close returns to its opener");
    await openFiles(page);
    await filesDialog.getByRole("button", { name: "Changes", exact: true }).click();
    await filesDialog.locator(".repo-change").filter({ hasText: "preview.webm" }).click();
    await mediaDiff.waitFor();
    await mediaDiff.getByRole("button", { name: "Open file", exact: true }).click();
    await page.locator(".modal.file-viewer video").waitFor();
    await preview.getByRole("button", { name: "Show beside the pane", exact: true }).evaluate((button: HTMLElement) => { button.click(); button.click(); });
    await panel.locator("video").waitFor();
    await mediaDiff.waitFor({ state: "detached" });
    await panel.getByRole("button", { name: "Close file", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => ({ state: history.state, pane: new URLSearchParams(location.search).get("pane") })).then(({ state, pane }) => ({ state: unmarked(state), pane })), { state: unmarked(beforeMediaDiff), pane }, "two clicks collapse once: one Close returns to the diff's opener, on the same pane");
    await openFiles(page);
    await filesDialog.getByRole("button", { name: "Changes", exact: true }).click();
    await filesDialog.locator(".repo-change").filter({ hasText: "preview.webm" }).click();
    await mediaDiff.waitFor();
    await mediaDiff.getByRole("button", { name: "Close diff", exact: true }).click();
    await mediaDiff.waitFor({ state: "detached" });
    await filesDialog.getByRole("button", { name: "Close files", exact: true }).click();
    await filesDialog.waitFor({ state: "detached" });
    console.log("PASS a wide video handoff stacks above the diff and Close file returns to the diff, also after two clicks");
    await sheetEntryLeft(page);
    await page.goBack();
    await page.waitForFunction((paneId) => new URLSearchParams(location.search).get("pane") === paneId, otherPane);
    await page.goBack();
    await page.waitForFunction((paneId) => new URLSearchParams(location.search).get("pane") === paneId, pane);
    await videoLink.waitFor();

    const setReopen = async (on: boolean) => {
      await page.evaluate((on) => {
        const { reopenFileOnReturn: _, ...settings } = JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as Record<string, unknown>;
        localStorage.setItem("ovis:settings", JSON.stringify(on ? { ...settings, reopenFileOnReturn: true } : settings));
      }, on);
      await reloadFollowingEnd(page);
      await videoLink.waitFor();
      if (await showSidebar.count()) await showSidebar.click();
      await rowOf(otherPane).waitFor();
    };
    const onPane = (paneId: string) => page.waitForFunction((paneId) => new URLSearchParams(location.search).get("pane") === paneId, paneId);
    const fileEntry = () => page.evaluate(() => (history.state?.["ovis:file-preview"] as { paneId?: string } | undefined)?.paneId ?? null);
    await setReopen(true);
    const entryIndex = () => page.evaluate(() => (window as unknown as { navigation: { currentEntry: { index: number } } }).navigation.currentEntry.index);
    const startIndex = await entryIndex();
    await notesLink.press("Enter");
    await panel.getByText("File preview history regression", { exact: true }).waitFor();
    const keptLength = await page.evaluate(() => history.length);
    await rowOf(otherPane).click();
    await onPane(otherPane);
    await panel.waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
    assert.equal(await panel.count(), 0, "with Reopen files on return, the file still closes on a switch to another tab");
    assert.equal(await page.evaluate(() => history.length), keptLength + 1, "the move is pushed over the file's entry, which keeps the file");
    assert.equal(await fileEntry(), null, "the other pane's entry holds no file");
    await page.goBack();
    await onPane(pane);
    await panel.getByText("File preview history regression", { exact: true }).waitFor();
    assert.equal(await fileEntry(), pane, "Back to the first tab shows its file again from its own entry");
    await rowOf(otherPane).click();
    await onPane(otherPane);
    await panel.waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
    await rowOf(pane).click();
    await onPane(pane);
    await panel.getByText("File preview history regression", { exact: true }).waitFor();
    assert.equal(await fileEntry(), pane, "a switch back from the sidebar opens the file on an entry of its own");
    await panel.getByRole("button", { name: "Close file", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    assert.equal(await selectedPane(), pane, "closing the reopened file steps back onto the move's entry, on the same pane");
    assert.equal(await fileEntry(), null, "Close leaves no file entry");
    await rowOf(otherPane).click();
    await onPane(otherPane);
    await rowOf(pane).click();
    await onPane(pane);
    await videoLink.waitFor();
    await panel.waitFor({ state: "attached", timeout: 1_000 }).catch(() => {});
    assert.equal(await panel.count(), 0, "a file closed on its tab stays closed on the next return");
    const steps = startIndex - await entryIndex();
    await page.evaluate((steps) => { history.go(steps); }, steps);
    await page.waitForFunction((startIndex) => (window as unknown as { navigation: { currentEntry: { index: number } } }).navigation.currentEntry.index === startIndex, startIndex);
    await onPane(pane);
    await setReopen(false);
    assert.equal(await fileEntry(), null, "back on the pane's own entry, which holds no file");
    console.log("PASS Reopen files on return: Back and a sidebar switch show the file again; one closed on its tab stays closed");

    await setReopen(true);
    await rowOf(sidePane).waitFor();
    const sameStart = await entryIndex();
    const sideNotes = page.getByRole("button", { name: "side notes", exact: true });
    await rowOf(sidePane).click();
    await onPane(sidePane);
    await activateWithPaneDiagnostic(page, sideNotes, "side notes", sidePane);
    await panel.getByText("Side pane notes", { exact: true }).waitFor();
    await rowOf(pane).click();
    await onPane(pane);
    await activateWithPaneDiagnostic(page, notesLink, "notes", pane);
    await panel.getByText("File preview history regression", { exact: true }).waitFor();
    // the viewer showing the first pane's file is marked: a viewer the switch reused would keep that
    // file's loaded content, and show it for the side pane's file until it read its own
    await panel.evaluate((element) => { (element as HTMLElement & { firstPaneViewer?: boolean }).firstPaneViewer = true; });
    await rowOf(sidePane).click();
    await onPane(sidePane);
    await panel.getByText("Side pane notes", { exact: true }).waitFor();
    assert.equal(await panel.evaluate((element) => (element as HTMLElement & { firstPaneViewer?: boolean }).firstPaneViewer === true), false, "the side pane's file of the same path opens in a viewer of its own");
    assert.equal(await panel.getByText("File preview history regression", { exact: true }).count(), 0, "the side pane's file shows none of the first pane's content");
    await panel.getByRole("button", { name: "Close file", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    await page.evaluate((steps) => { history.go(steps); }, sameStart - await entryIndex());
    await page.waitForFunction((index) => (window as unknown as { navigation: { currentEntry: { index: number } } }).navigation.currentEntry.index === index, sameStart);
    await onPane(pane);
    await setReopen(false);
    await workspaceClose(m.sideWorkspace as string);
    m.sideWorkspace = undefined;
    await rowOf(sidePane).waitFor({ state: "detached" });
    console.log("PASS two panes with a file of the same path: coming back to one shows its own file");

    const goTo = async (index: number) => {
      await page.evaluate((steps) => { history.go(steps); }, index - await entryIndex());
      await page.waitForFunction((index) => (window as unknown as { navigation: { currentEntry: { index: number } } }).navigation.currentEntry.index === index, index);
    };
    const paneIndex = await entryIndex();
    await rowOf(otherPane).click();
    await onPane(otherPane);
    await openFiles(page);
    await filesDialog.getByRole("button", { name: /notes\.txt/ }).click();
    await filesDialog.waitFor({ state: "detached" });
    await panel.getByText("File preview history regression", { exact: true }).waitFor();
    assert.equal(await fileEntry(), otherPane, "the other pane's file is on its own entry");
    const otherFileIndex = await entryIndex();
    await page.goBack();
    await panel.waitFor({ state: "detached" });
    await goTo(paneIndex);
    await onPane(pane);

    await workspaceClose(m.otherWorkspace);
    m.otherWorkspace = undefined;
    await rowOf(otherPane).waitFor({ state: "detached" });
    assert.equal(await selectedPane(), pane, "closing the other workspace leaves the selection on the pane");
    await goTo(otherFileIndex);
    await page.waitForFunction(() => history.state?.["ovis:file-preview"] === undefined, undefined, { timeout: 5_000 }).catch(() => {});
    assert.equal(await fileEntry(), null, "the closed pane's file is released from the entry Forward landed on");
    assert.equal(await panel.count(), 0, "the closed pane's file is not shown over another pane");
    await goTo(paneIndex);
    await onPane(pane);
    console.log("PASS Forward onto a closed pane's file entry leaves the file behind");

    for (const width of [1280, 980, 979]) {
      await page.setViewportSize({ width, height: 800 });
      await openFiles(page);
      await filesDialog.getByRole("button", { name: "Changes", exact: true }).click();
      const whereNow = async (): Promise<{ state: unknown; url: string }> => {
        const { state, url } = await page.evaluate(() => ({ state: history.state as unknown, url: location.href }));
        return { state: unmarked(state), url };
      };
      const beforeDiff = await whereNow();
      await filesDialog.locator(".repo-change").filter({ hasText: "notes.txt" }).click();
      const diff = page.locator(".repo-diff-viewer");
      await diff.waitFor();
      const diffLength = await page.evaluate(() => history.length);
      await diff.getByRole("button", { name: "Open file", exact: true }).click();
      if (width < 980) {
        const modal = page.getByRole("dialog", { name: "notes.txt", exact: true });
        await modal.getByText("File preview history regression", { exact: true }).waitFor();
        assert.equal(await diff.count(), 1, "below 980px the modal file keeps the diff beneath it");
        await modal.getByRole("button", { name: "Close file", exact: true }).click();
        await modal.waitFor({ state: "detached" });
        await diff.waitFor();
        await diff.getByRole("button", { name: "Close diff", exact: true }).click();
        await diff.waitFor({ state: "detached" });
        await filesDialog.getByRole("button", { name: "Close files", exact: true }).click();
        await filesDialog.waitFor({ state: "detached" });
        console.log("PASS real App below 980px keeps the modal file above the diff; Close file returns to the diff");
        continue;
      }
      await panel.getByText("File preview history regression", { exact: true }).waitFor();
      await diff.waitFor({ state: "detached" });
      await filesDialog.waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => history.length), diffLength, "the file replaces rather than pushes over the diff");
      assert.equal(await page.evaluate(() => history.state?.["ovis:repo-diff"]), undefined, "no stale diff target remains in the file entry");
      const close = panel.getByRole("button", { name: "Close file", exact: true });
      assert.equal(await close.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }), true, "Close file is hit-testable in the interactive panel");
      if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `file-panel-diff-to-file-${width}.png`) });
      await close.click();
      await panel.waitFor({ state: "detached" });
      assert.equal(await diff.count(), 0, "one Close file does not uncover the diff");
      assert.deepEqual(await whereNow(), beforeDiff, "one Close file returns to where the diff opened");
      await page.goForward();
      await panel.getByText("File preview history regression", { exact: true }).waitFor();
      await page.reload();
      await panel.getByText("File preview history regression", { exact: true }).waitFor();
      assert.equal(await page.locator(".repo-diff-scrim, .files-dialog").count(), 0, "reload restores only the file panel");
      await page.goBack();
      await panel.waitFor({ state: "detached" });
      assert.deepEqual(await whereNow(), beforeDiff, "one Back consumes the handed-off entry after reload");
      console.log(`PASS real App ${width}px diff -> readable file closes both dialogs, exposes Close file, replaces history, reloads, and consumes one Close/Back without a stale diff`);
    }
    await page.setViewportSize({ width: 390, height: 844 });

    await page.getByRole("button", { name: "notes", exact: true }).click();
    const notes = page.getByRole("dialog", { name: "notes.txt", exact: true });
    await notes.getByText("File preview history regression", { exact: true }).waitFor();
    await reloadFollowingEnd(page);
    await notes.getByText("File preview history regression", { exact: true }).waitFor();
    await page.goBack();
    await notes.waitFor({ state: "hidden" });
    await videoLink.waitFor();
    // reloaded and gone back: the chat's follow to its end can take the link from under a pointer
    await videoLink.dispatchEvent("click");
    await preview.waitFor();
    await preview.getByRole("button", { name: "Close file", exact: true }).click();
    await preview.waitFor({ state: "hidden" });
    await page.goBack();
    assert.equal(page.url(), `${origin}/api/health`, "no ghost modal entry or back trap after explicit close");
    assert.deepEqual(errors, []);
    console.log("PASS text preview survives reload; closed viewers leave normal Back navigation intact");
  }
  const virtualRows = () => page.evaluate(() => document.querySelector("diffs-container")?.shadowRoot?.querySelectorAll("[data-line]").length ?? 0);
  if (m.units.secondVisit) {
    await page.goto(`${origin}/?pane=${encodeURIComponent(pane)}`);
    await viewerWait("the file URI label opens the file",
      () => page.getByRole("button", { name: "file URI notes", exact: true }).tap().catch(pageStateOn(page, "tap the chat's file URI link after a fresh load", "file URI notes")),
      () => page.locator(".file-viewer-text").waitFor());
    assert.match(await page.locator(".file-viewer-text").innerText(), /File preview history regression/);
    console.log("PASS Chat file URI label opens file content through touch");
    await viewerWait("Close file closes the file", () => page.getByRole("button", { name: "Close file", exact: true }).click(), () => page.locator(".file-viewer").waitFor({ state: "hidden" }));
    await viewerWait("the folder URI opens the folder", () => page.getByRole("button", { name: "folder", exact: true }).tap(), () => page.locator(".file-viewer .dir-browser").waitFor());
    await viewerWait("the folder's notes.txt opens", () => page.locator(".file-viewer .dir-browser").getByRole("button", { name: /notes.txt/ }).tap(),
      () => page.locator(".file-viewer-text").waitFor());
    assert.match(await page.locator(".file-viewer-text").innerText(), /File preview history regression/);
    console.log("PASS Chat folder URI opens directory browser through touch");
    await viewerWait("Close file closes the folder's file", () => page.getByRole("button", { name: "Close file", exact: true }).click(), () => page.locator(".file-viewer").waitFor({ state: "hidden" }));
    await viewerWait("the plain file URI opens the file", () => page.getByRole("button", { name: new URL(`file://${join(root, "notes.txt")}`).href, exact: true }).tap(),
      () => page.locator(".file-viewer-text").waitFor());
    assert.match(await page.locator(".file-viewer-text").innerText(), /File preview history regression/);
    console.log("PASS Chat plain file URI opens content through touch");
    await page.getByRole("button", { name: "Close file", exact: true }).click();
    await page.locator(".file-viewer").waitFor({ state: "hidden" });

    const guide = page.getByRole("dialog", { name: "guide.md", exact: true });
    await page.getByRole("button", { name: "guide", exact: true }).click();
    await guide.getByRole("heading", { name: "Guide", exact: true }).waitFor();
    await guide.locator(".hl-keyword", { hasText: "const" }).waitFor();
    assert.equal(await guide.getByRole("button", { name: "Show source", exact: true }).getAttribute("aria-pressed"), "false");
    // a new tab is an in-app view in an installed app on a phone, where saving is not always offered
    const download = guide.getByRole("link", { name: "Download", exact: true, includeHidden: true });
    assert.equal(await download.getAttribute("download"), "guide.md", "the file can be saved from the viewer");
    assert.match(await download.getAttribute("href") ?? "", /\/api\/fs\/file\?.*download=1/);
    assert.equal(await guide.getByRole("button", { name: "Wrap long lines", exact: true }).count(), 0, "Wrap is for code, not the rendered Markdown");
    console.log("PASS Markdown opens as a Preview with a highlighted code block");
    const textStyle = (selector: string) => page.locator(selector).first().evaluate((element) => {
      const style = getComputedStyle(element);
      const heading = element.querySelector(".markdown-h1");
      return { fontSize: style.fontSize, fontFamily: style.fontFamily, headingSize: heading === null ? null : getComputedStyle(heading).fontSize };
    });
    const chatText = await textStyle(".chat-transcript .chat-turn-agent .markdown");
    const previewText = await textStyle(".file-viewer-markdown");
    assert.ok(Math.abs(Number.parseFloat(chatText.fontSize) - 16 * 17 / 14) < 0.05, `the chat font size is applied in the chat: ${chatText.fontSize}`);
    assert.match(chatText.fontFamily, /^Georgia,/);
    assert.equal(previewText.fontSize, chatText.fontSize, "the preview's text has the chat's font size");
    assert.equal(previewText.fontFamily, chatText.fontFamily, "the preview's text has the chat's font");
    assert.ok(Math.abs(Number.parseFloat(previewText.headingSize ?? "") - 30 * 17 / 14) < 0.05, `its headings scale with it: ${previewText.headingSize}`);
    assert.equal(await page.locator(".file-viewer-markdown").evaluate((element) => getComputedStyle(element).maxWidth), "820px", "Default is the chat's Default lane");
    await page.setViewportSize({ width: 2560, height: 1080 });
    const maxWidth = await page.waitForFunction(() => {
      const preview = document.querySelector(".file-viewer-markdown");
      const chat = document.querySelector(".chat-transcript");
      const maxWidth = preview === null ? "" : getComputedStyle(preview).maxWidth;
      return chat !== null && maxWidth === `${chat.getBoundingClientRect().width}px` && maxWidth === "960px" ? maxWidth : false;
    });
    assert.equal(await maxWidth.jsonValue(), "960px", "Default is as wide as the chat's lane");
    assert.deepEqual(await page.evaluate(() => ({
      root: document.documentElement.style.getPropertyValue("--chat-w"),
      viewer: (document.querySelector<HTMLElement>("aside.file-panel") ?? document.querySelector<HTMLElement>(".file-viewer"))?.style.getPropertyValue("--chat-w") !== "",
    })), { root: "", viewer: true }, "the viewer carries the lane, not the document");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.match(await guide.locator(".file-viewer-markdown pre, .file-viewer-markdown .hl-code").first().evaluate((element) => getComputedStyle(element).fontFamily), /monospace/, "its code stays monospace");
    console.log("PASS A Markdown preview takes the chat's font size, font and width");
    await guide.getByRole("button", { name: "Show source", exact: true }).click();
    await guide.locator(".file-viewer-text .hl-line").first().waitFor();
    assert.equal(await guide.locator(".file-viewer-text .hl-line").count(), 8);
    assert.match(await guide.locator(".file-viewer-text").innerText(), /# Guide/);
    assert.equal(await guide.locator(".file-viewer-text[data-line-numbers]").count(), 1, "a gutter");
    assert.match(await guide.locator(".file-viewer-text").evaluate((pre) => getComputedStyle(pre).counterReset), /\bline\b/);
    const gutter = await guide.locator(".file-viewer-text .hl-line").evaluateAll((lines) => lines.map((line) => {
      const before = getComputedStyle(line, "::before");
      return { content: before.content, width: parseFloat(before.width) || 0 };
    }));
    assert.ok(gutter.every((line) => line.content === "counter(line)" && line.width > 0), `numbers drawn: ${JSON.stringify(gutter)}`);
    assert.doesNotMatch(await guide.locator(".file-viewer-text").innerText(), /^1/);
    if (process.env.UI_EVIDENCE_DIR) await guide.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, "code-line-numbers.png") });
    console.log("PASS Code shows the Markdown source, one numbered line each");
    const raw = guide.getByRole("link", { name: "Open raw file", exact: true, includeHidden: true });
    assert.equal(await raw.getAttribute("target"), "_blank");
    assert.match(await raw.getAttribute("href") ?? "", /\/api\/fs\/file/);
    await guide.getByRole("button", { name: "Copy file", exact: true }).waitFor();
    console.log("PASS Open raw file opens the original bytes in a new tab; Copy is offered");
    assert.equal(await guide.getByRole("button", { name: "Wrap long lines", exact: true }).count(), 0, "wrapping is a setting, not a header action");
    assert.equal(await guide.locator(".file-viewer-text[data-wrap]").count(), 0, "lines do not wrap by default");
    await guide.getByRole("button", { name: "Show source", exact: true }).click();
    // When nothing can copy (no clipboard API on plain-HTTP LAN, and the browser's copy command
    // refused) Copy selects the source: from a Preview it switches to Code first
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("no clipboard")) }, configurable: true });
      document.execCommand = () => false;
    });
    await guide.getByRole("button", { name: "Copy file", exact: true }).click();
    await guide.locator(".file-viewer-text .hl-line").first().waitFor();
    assert.equal(await guide.getByRole("button", { name: "Show source", exact: true }).getAttribute("aria-pressed"), "true");
    const sourceText = await guide.locator(".file-viewer-text").innerText();
    assert.match(sourceText, /See \[notes\]\(\.\.\/notes\.txt\)\./);
    assert.ok(sourceText.endsWith("\n"), "the Markdown source keeps its final newline");
    assert.equal(await guide.locator(".file-viewer-text code").textContent(), sourceText, "the source DOM keeps its final newline");
    // Chromium omits the final newline from Selection.toString() even for a plain pre/code.
    const selected = await page.evaluate((source) => {
      const selection = window.getSelection()!;
      const actual = selection.toString();
      const baseline = document.createElement("pre");
      const code = document.createElement("code"); code.textContent = source;
      baseline.append(code); document.body.append(baseline);
      const range = document.createRange(); range.selectNodeContents(baseline);
      selection.removeAllRanges(); selection.addRange(range);
      const expected = selection.toString();
      baseline.remove(); selection.removeAllRanges();
      return { actual, expected };
    }, sourceText);
    assert.equal(selected.actual, selected.expected, "the selection matches a native pre/code of the Markdown source");
    await guide.getByRole("button", { name: "Copy file", exact: true }).click();
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), selected.expected, "from Code, Copy selects the source in place");
    console.log("PASS When nothing can copy, Copy selects the Markdown source (switching a Preview to Code)");
    await guide.getByRole("button", { name: "Show source", exact: true }).click();
    await guide.getByRole("button", { name: "notes", exact: true }).click();
    const linked = page.getByRole("dialog", { name: "notes.txt", exact: true });
    await linked.waitFor();
    assert.doesNotMatch(await linked.locator(".file-viewer-meta").getAttribute("title") ?? "", /\/docs\//);
    console.log("PASS A link in a Markdown preview opens the file it names");
    // the linked file's viewer rises anew: a press while it rises can come up beside the button and click nothing
    await sheetsSettled(page);
    await page.getByRole("button", { name: "Close file", exact: true }).click();
    await page.locator(".file-viewer").waitFor({ state: "hidden" });

    const coloredRows = () => page.evaluate(() => document.querySelector("diffs-container")?.shadowRoot?.querySelectorAll("[data-line] span[style*='--herdr-code-token']").length ?? 0);
    await page.getByRole("button", { name: "big", exact: true }).click();
    const big = page.getByRole("dialog", { name: "big.txt", exact: true });
    const cut = big.locator(".file-viewer-meta .file-viewer-notice");
    await cut.waitFor();
    assert.match(await cut.innerText(), /^8 MB of 9 MB/);
    assert.equal(await cut.getAttribute("title"), "Showing the first 8 MB of 9 MB.");
    assert.equal(await big.getByRole("button", { name: "Copy file", exact: true }).count(), 0);
    assert.equal(await big.getByText("Too long to highlight").count(), 0, "plain text is never too long to highlight");
    await page.waitForFunction(() => (document.querySelector("diffs-container")?.shadowRoot?.querySelectorAll("[data-line]").length ?? 0) > 0);
    assert.ok((await virtualRows()) < 500, "8 MB of text is a bounded window of rows");
    assert.equal(await big.locator(".file-viewer-text").count(), 0, "not an element per line");
    assert.deepEqual(await frozen(), [], "no task held the page for two seconds");
    console.log("PASS A text file past the source budget shows its first 8 MB as a window of rows, says so in its header and has no Copy");
    await page.getByRole("button", { name: "Close file", exact: true }).click();
    await page.locator(".file-viewer").waitFor({ state: "hidden" });

    await page.evaluate(() => {
      const settings = JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as Record<string, unknown>;
      localStorage.setItem("ovis:settings", JSON.stringify({ ...settings, wrapCode: true }));
    });
    await reloadFollowingEnd(page);
    await page.locator(".conn-live").waitFor();
    // the reloaded chat's follow to its end can take the link from under a pointer
    await activateInTranscript(page, page.getByRole("button", { name: "big code", exact: true }));
    const bigCode = page.getByRole("dialog", { name: "big.ts", exact: true });
    await page.waitForFunction(() => (document.querySelector("diffs-container")?.shadowRoot?.querySelectorAll("[data-line]").length ?? 0) > 0);
    assert.equal(await bigCode.locator(".file-viewer-meta .file-viewer-notice").getAttribute("title"), "Too long to highlight");
    assert.equal(await coloredRows(), 0, "the rows are plain");
    await bigCode.getByRole("button", { name: "Copy file", exact: true }).waitFor();
    console.log("PASS Code past the colors bound opens whole as plain rows, and the header says why");
    assert.equal(await page.evaluate(() => document.querySelector("diffs-container")!.shadowRoot!.querySelector("pre")!.getAttribute("data-overflow")), "wrap");
    console.log("PASS Settings → Wrap long lines wraps the code");
    await page.getByRole("button", { name: "Close file", exact: true }).click();
    await page.locator(".file-viewer").waitFor({ state: "hidden" });

    // code past an element per line but within the colors bound: colored in the virtualizer's worker, served by this server under its CSP
    await page.getByRole("button", { name: "mid code", exact: true }).click();
    const midCode = page.getByRole("dialog", { name: "mid.ts", exact: true });
    await page.waitForFunction(() => (document.querySelector("diffs-container")?.shadowRoot?.querySelectorAll("[data-line] span[style*='--herdr-code-token']").length ?? 0) > 0, undefined, { timeout: 20_000 });
    assert.equal(await midCode.locator(".file-viewer-notice").count(), 0, "a colored source has no notice");
    await midCode.getByRole("button", { name: "Copy file", exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log("PASS Code of 3 000 lines is colored in the virtualizer's worker under the server's CSP");
    await page.getByRole("button", { name: "Close file", exact: true }).click();
    await page.locator(".file-viewer").waitFor({ state: "hidden" });

    for (const label of ["source column", "source range"]) {
      await page.getByRole("button", { name: label, exact: true }).click();
      const target = page.getByRole("dialog", { name: "target.ts", exact: true });
      const marked = target.locator(".file-viewer-text .hl-line.is-marked");
      await marked.waitFor();
      await sheetsSettled(page);
      assert.equal(await marked.count(), 1);
      assert.equal(await marked.getAttribute("data-line"), "60");
      assert.equal(await marked.textContent(), "export const line60 = 60;");
      assert.equal(await target.locator(".file-viewer-text code").textContent(), targetSource);
      const visible = await marked.evaluate((line) => {
        const body = line.closest(".file-viewer-body");
        if (!body) return false;
        const target = line.getBoundingClientRect(), viewport = body.getBoundingClientRect();
        return target.top >= viewport.top && target.bottom <= viewport.bottom && body.scrollTop > 0;
      });
      assert.ok(visible, "requested first line is scrolled into the viewer");
      await target.getByRole("button", { name: "Close file", exact: true }).click();
      await target.waitFor({ state: "hidden" });
    }
    await page.getByRole("button", { name: "Markdown line", exact: true }).click();
    const anchored = page.getByRole("dialog", { name: "guide.md", exact: true });
    await anchored.locator(".hl-line.is-marked[data-line='6']").waitFor();
    assert.equal(await anchored.getByRole("button", { name: "Show source", exact: true }).getAttribute("aria-pressed"), "true");
    const popupOpened = page.waitForEvent("popup");
    await (await fileAction(anchored, "Open in a new tab")).click();
    const anchoredTab = await popupOpened;
    await anchoredTab.locator(".file-reader .hl-line.is-marked[data-line='6']").waitFor();
    assert.ok(new URL(anchoredTab.url()).searchParams.get("read")?.endsWith("guide.md#L6"));
    await anchoredTab.close();
    await anchored.getByRole("button", { name: "Show source", exact: true }).click();
    await anchored.locator(".file-viewer-markdown").getByRole("heading", { name: "Guide", exact: true }).waitFor();
    assert.equal(await anchored.locator(".hl-line.is-marked").count(), 0);
    await anchored.getByRole("button", { name: "Close file", exact: true }).click();
    await anchored.waitFor({ state: "hidden" });
    for (const [label, name, line] of [["past end", "notes.txt", "999"], ["past preview", "big.txt", "999999"]] as const) {
      await page.getByRole("button", { name: label, exact: true }).click();
      const target = page.getByRole("dialog", { name, exact: true });
      await target.locator(".file-viewer-text, diffs-container").first().waitFor();
      const notice = target.locator(".file-viewer-notice");
      await notice.waitFor();
      assert.ok((await notice.getAttribute("title"))?.includes(line), "notice names the unavailable requested line");
      assert.equal(await target.locator(".hl-line.is-marked").count(), 0, "no misleading jump");
      assert.equal(await page.evaluate(() => document.querySelector("diffs-container")?.shadowRoot?.querySelectorAll("[data-line][data-selected-line]").length ?? 0), 0, "no misleading mark");
      await target.getByRole("button", { name: "Close file", exact: true }).click();
      await target.waitFor({ state: "hidden" });
    }
    await page.getByRole("button", { name: "capped line", exact: true }).click();
    const capped = page.getByRole("dialog", { name: "lines.txt", exact: true });
    await page.waitForFunction(() => document.querySelector("diffs-container")?.shadowRoot?.querySelector('[data-line="5"][data-selected-line]') != null);
    assert.equal(await capped.locator(".file-viewer-notice").getAttribute("title"), "Showing the first 200,000 lines of this file. Download it to read the rest.");
    assert.equal(await capped.getByRole("button", { name: "Copy file", exact: true }).count(), 0, "a cut file has no Copy");
    await capped.getByRole("button", { name: "Close file", exact: true }).click();
    await capped.waitFor({ state: "hidden" });
    console.log("PASS Line references mark and scroll the first source line, survive Markdown reader tabs, and explain unavailable lines");

    await page.getByRole("button", { name: "deep quotes", exact: true }).click();
    const deep = page.getByRole("dialog", { name: "deep.md", exact: true });
    const deepest = deep.locator(".file-viewer-markdown blockquote p", { hasText: "> deepest" });
    await deepest.waitFor({ state: "attached" });
    const quoteDepth = await deepest.evaluate((element) => {
      let depth = 0;
      for (let parent = element.parentElement; parent; parent = parent.parentElement) if (parent.tagName === "BLOCKQUOTE") depth += 1;
      return depth;
    });
    assert.equal(quoteDepth, 33, "the quote nests to the parser's limit");
    assert.equal(await deep.getByRole("alert").count(), 0, "the preview renders, not its fallback");
    console.log("PASS A Markdown file of 20 000 nested quotes renders, and the app stays");
    await page.getByRole("button", { name: "Close file", exact: true }).click();
    await page.locator(".file-viewer").waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "empty", exact: true }).click();
    const empty = page.getByRole("dialog", { name: "empty.txt", exact: true });
    await empty.getByRole("button", { name: "Copy file", exact: true }).waitFor();
    assert.equal(await empty.getByRole("alert").count(), 0);
    assert.equal(await empty.locator(".file-viewer-notice").count(), 0, "an empty file is not cut short");
    console.log("PASS An empty file opens as an empty file, not as an error");
    await page.getByRole("button", { name: "Close file", exact: true }).click();
    await page.locator(".file-viewer").waitFor({ state: "hidden" });
  }

  if (m.units.markdownTabs) for (const width of [390, 1440]) {
    for (const theme of ["dark", "light"]) {
      const context = await withoutWorker(await browser.newContext({ viewport: { width, height: 900 }, isMobile: width === 390, hasTouch: width === 390 }));
      await drawsNoDroplet(context);
      await context.addInitScript((theme) => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", theme })), theme);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      // Don't start the chat stress fixture behind the phone's preview while Mermaid draws and Chromium captures it.
      await page.goto(`${origin}/?pane=${encodeURIComponent(pane)}&view=terminal&file=${encodeURIComponent(markdownPath)}`);
      const markdown = page.locator('.file-viewer-markdown[data-drawn="complete"]');
      await markdown.getByRole("heading", { name: "Markdown preview", exact: true }).waitFor();
      await markdown.getByRole("cell", { name: "Ready", exact: true }).waitFor();
      await markdown.locator(".markdown-mermaid svg").waitFor();
      await markdown.getByRole("button", { name: "Enlarge diagram", exact: true }).waitFor();
      assert.equal((await markdown.innerText()).includes("<p"), false, "HTML tags are not shown as text");
      assert.equal(await markdown.locator('.markdown-center img[alt="Logo"]').getAttribute("width"), "64");
      assert.equal(await markdown.locator(".markdown-center").first().evaluate((node) => getComputedStyle(node).textAlign), "center");
      await markdown.getByRole("link", { name: "website", exact: true }).waitFor();
      await page.waitForFunction(() => {
        const images = document.querySelectorAll<HTMLImageElement>(".file-viewer-markdown img");
        return images.length === 2 && [...images].every((image) => image.complete && image.naturalWidth === 240);
      });
      await sheetsSettled(page);
      if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `markdown-inline-${width}-${theme}.png`) });
      const popupReady = context.waitForEvent("page");
      await (await fileAction(page.locator(".file-viewer"), "Open in a new tab")).click();
      const popup = await popupReady;
      popup.setDefaultTimeout(10_000);
      await popup.setViewportSize({ width, height: 900 });
      await popup.locator(".file-reader").waitFor();
      assert.ok(new URL(popup.url()).searchParams.get("read")?.endsWith("preview #1 & 한글.MD"), popup.url());
      const rendered = popup.locator(".file-viewer-markdown");
      await rendered.getByRole("heading", { name: "Markdown preview", exact: true }).waitFor();
      await rendered.getByRole("cell", { name: "Ready", exact: true }).waitFor();
      const sourceToggle = popup.getByRole("button", { name: "Show source", exact: true });
      await sourceToggle.click();
      await popup.locator(".file-viewer-text[data-line-numbers] .hl-line").first().waitFor();
      assert.equal(await popup.locator(".file-viewer-text code").textContent(), markdownSource);
      await popup.getByRole("button", { name: "Copy file", exact: true }).waitFor();
      await sourceToggle.click();
      await popup.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>(".file-viewer-markdown img");
        return image?.complete && image.naturalWidth === 240;
      });
      await rendered.locator(".markdown-mermaid svg").waitFor();
      const raw = await popup.getByRole("link", { name: "Open raw file", exact: true, includeHidden: true }).getAttribute("href");
      assert.ok(raw);
      assert.equal(await (await context.request.get(`${origin}${raw}`)).text(), markdownSource);
      const download = await popup.getByRole("link", { name: "Download", exact: true, includeHidden: true }).getAttribute("href");
      assert.ok(download);
      const saved = await context.request.get(`${origin}${download}`);
      assert.match(saved.headers()["content-disposition"] ?? "", /attachment/);
      assert.equal(await saved.text(), markdownSource);
      await popup.reload();
      await rendered.getByRole("heading", { name: "Markdown preview", exact: true }).waitFor();
      await rendered.locator(".markdown-mermaid svg").waitFor();
      await popup.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>(".file-viewer-markdown img");
        return image?.complete && image.naturalWidth === 240;
      });
      await sheetsSettled(popup);
      assert.equal(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (process.env.UI_EVIDENCE_DIR) await popup.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `markdown-tab-${width}-${theme}.png`) });
      assert.equal(await popup.locator(".agents-sidebar, .terminal-host, .modal-scrim").count(), 0, "no app around the document");
      assert.equal(await popup.getByRole("button", { name: "Close file", exact: true }).count(), 0, "nothing to close: the tab is the document");
      assert.equal(await popup.getByRole("link", { name: "Open in a new tab", exact: true }).count(), 0);
      assert.match(await popup.title(), /^preview #1 & 한글\.MD · /);
      await rendered.getByRole("button", { name: /the other notes/ }).click();
      await rendered.getByRole("heading", { name: "Other notes", exact: true }).waitFor();
      assert.ok(new URL(popup.url()).searchParams.get("read")?.endsWith("/other.md"), popup.url());
      await popup.goBack();
      await rendered.getByRole("heading", { name: "Markdown preview", exact: true }).waitFor();
      await popup.close();
      await page.goto(`${origin}/?pane=${encodeURIComponent(pane)}&file=${encodeURIComponent(join(root, "target.ts") + ":60:8")}`);
      const marked = page.locator(".file-viewer-text .hl-line.is-marked");
      await marked.waitFor();
      await sheetsSettled(page);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      assert.equal(await marked.getAttribute("data-line"), "60");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (process.env.UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.UI_EVIDENCE_DIR, `source-line-${width}-${theme}.png`) });
      await context.close();
      console.log(`PASS Markdown inline/new tab/reload/raw/download: ${width}px ${theme}`);
    }
  }
  return { virtualRows };
}

export type FileViewerPanel = Awaited<ReturnType<typeof fileViewerPanel>>;

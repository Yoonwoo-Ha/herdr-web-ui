import { afterEach, beforeEach, describe, expect, it, jest, spyOn } from "bun:test";
import { act, createElement } from "react";
import type { UpdateStatus } from "../../../../packages/protocol/update.ts";
import { UpdateNotice } from "../components/UpdateControls.tsx";
import * as api from "./api.ts";
import * as lazyChunk from "./lazyChunk.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { SettingsProvider } from "./settings.ts";
import { useUpdates } from "./updates.ts";

const PAGE_BUILD = "a".repeat(40);
const PC_RELEASE = "b".repeat(40);

const managedAt = (revision: string): UpdateStatus => ({
  managed: true, auto_update: false, phase: "idle", current_revision: revision, latest_revision: revision,
  current_version: "0.5.14", latest_version: "0.5.14", available: false, checked_at: null, blocked_reason: null, error: null,
});

describe("the reload line for a PC that runs another release than this page", () => {
  let page: Page | null;
  let hook: ReturnType<typeof useUpdates>;
  let pcRelease: string;
  let restore: () => void;

  beforeEach(() => {
    page = null;
    pcRelease = PC_RELEASE;
    Object.assign(globalThis, { __APP_REVISION__: PAGE_BUILD });
    const status = spyOn(api, "fetchUpdateStatus").mockImplementation(async () => managedAt(pcRelease));
    const installed = spyOn(api, "fetchInstalledNotes").mockReturnValue(new Promise(() => {}));
    restore = () => { status.mockRestore(); installed.mockRestore(); Reflect.deleteProperty(globalThis, "__APP_REVISION__"); };
  });
  afterEach(async () => {
    try { await page?.close(); } finally { restore(); }
  });

  async function open(url: string, { hosted = false, kept = new Map<string, string>() } = {}): Promise<Page> {
    await page?.close();
    const opened = openPage(url);
    page = opened;
    for (const [key, value] of kept) opened.window.localStorage.setItem(key, value);
    if (hosted) {
      const meta = opened.window.document.createElement("meta");
      meta.setAttribute("name", "ovis-shell");
      meta.setAttribute("content", "relay");
      opened.window.document.head.appendChild(meta);
    }
    function Probe() {
      hook = useUpdates(true);
      return createElement(UpdateNotice, { updates: hook, onOpen: () => undefined });
    }
    await opened.render(createElement(SettingsProvider, null, createElement(Probe)));
    await act(async () => { await api.fetchUpdateStatus(); });
    expect(hook.status?.current_revision).toBe(pcRelease);
    return opened;
  }

  function storageOf(opened: Page): Map<string, string> {
    const storage = opened.window.localStorage;
    return new Map(Array.from({ length: storage.length }, (_, index) => {
      const key = storage.key(index)!;
      return [key, storage.getItem(key)!] as const;
    }));
  }

  async function reloadFromLine(opened: Page): Promise<Map<string, string>> {
    const reloads = spyOn(opened.window.location, "reload").mockImplementation(() => undefined);
    const button = [...opened.container.querySelectorAll<HTMLButtonElement>(".update-notice button")].find((element) => element.textContent === "Reload app");
    expect(button).toBeDefined();
    await act(async () => { button!.click(); });
    expect(reloads).toHaveBeenCalledTimes(1);
    return storageOf(opened);
  }

  it("asks for no reload on the hosted shell's page, whose client a reload does not change", async () => {
    await open(`http://localhost/s/${"c".repeat(32)}/`, { hosted: true });
    expect(hook.reload).toBeNull();
  });

  it("still says the app was updated on the PC's own page, which a reload brings up to its release", async () => {
    await open("http://localhost/");
    expect(hook.reload).toBe("updated");
  });

  it("does not come back after its reload for the same page and PC releases, and comes once for the PC's next release", async () => {
    let kept = await reloadFromLine(await open("http://localhost/"));
    const reloaded = await open("http://localhost/", { kept });
    expect(hook.reload).toBeNull();
    expect(reloaded.container.querySelector(".update-notice")).toBeNull();

    pcRelease = "d".repeat(40);
    const updated = await open("http://localhost/", { kept: storageOf(reloaded) });
    expect(hook.reload).toBe("updated");
    kept = await reloadFromLine(updated);
    await open("http://localhost/", { kept });
    expect(hook.reload).toBeNull();
  });

  it("keeps asking to reload a part that failed to load, after its reload and under a remembered pair", async () => {
    const chunk = spyOn(lazyChunk, "lazyChunkFailed").mockReturnValue(true);
    try {
      pcRelease = PAGE_BUILD;
      let kept = await reloadFromLine(await open("http://localhost/"));
      await open("http://localhost/", { kept });
      expect(hook.reload).toBe("incomplete");

      chunk.mockReturnValue(false);
      pcRelease = PC_RELEASE;
      kept = await reloadFromLine(await open("http://localhost/", { kept }));
      chunk.mockReturnValue(true);
      await open("http://localhost/", { kept });
      expect(hook.reload).toBe("incomplete");
    } finally { chunk.mockRestore(); }
  });
});

describe("the update status poll lifecycle", () => {
  let page: Page | null = null;
  let restore: (() => void) | null = null;

  afterEach(async () => {
    jest.useRealTimers();
    try { await page?.close(); } finally { restore?.(); page = null; restore = null; }
  });

  function mount(read: () => Promise<UpdateStatus>): { getHook: () => ReturnType<typeof useUpdates>; render: Promise<void>; status: ReturnType<typeof spyOn<typeof api, "fetchUpdateStatus">> } {
    const status = spyOn(api, "fetchUpdateStatus").mockImplementation(read);
    const notes = spyOn(api, "fetchInstalledNotes").mockReturnValue(new Promise(() => {}));
    restore = () => { status.mockRestore(); notes.mockRestore(); };
    const opened = openPage();
    page = opened;
    let hook!: ReturnType<typeof useUpdates>;
    const render = opened.render(createElement(() => { hook = useUpdates(true); return null; }));
    return { getHook: () => hook, render, status };
  }

  it("uses the idle delay after a successful status read", async () => {
    jest.useFakeTimers();
    const { getHook, render, status } = mount(async () => managedAt(PC_RELEASE));
    await render;
    await act(async () => {});
    expect(status).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(29_999);
    expect(status).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    await act(async () => {});
    expect(status).toHaveBeenCalledTimes(2);
    expect(getHook().status).toEqual(managedAt(PC_RELEASE));
  });

  it("does not start while the page is hidden, then starts on return", async () => {
    const opened = openPage();
    page = opened;
    Object.defineProperty(opened.window.document, "visibilityState", { configurable: true, value: "hidden" });
    const status = spyOn(api, "fetchUpdateStatus").mockResolvedValue(managedAt(PC_RELEASE));
    const notes = spyOn(api, "fetchInstalledNotes").mockReturnValue(new Promise(() => {}));
    restore = () => { status.mockRestore(); notes.mockRestore(); };
    await opened.render(createElement(() => { useUpdates(true); return null; }));
    expect(status).not.toHaveBeenCalled();
    Object.defineProperty(opened.window.document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => { opened.window.document.dispatchEvent(new opened.window.Event("visibilitychange")); });
    expect(status).toHaveBeenCalledTimes(1);
  });

  it("drops a poll answer that arrives after the page becomes hidden", async () => {
    let answer!: (status: UpdateStatus) => void;
    const pending = new Promise<UpdateStatus>((resolve) => { answer = resolve; });
    const opened = openPage();
    page = opened;
    const status = spyOn(api, "fetchUpdateStatus").mockReturnValue(pending);
    const notes = spyOn(api, "fetchInstalledNotes").mockReturnValue(new Promise(() => {}));
    restore = () => { status.mockRestore(); notes.mockRestore(); };
    let hook!: ReturnType<typeof useUpdates>;
    await opened.render(createElement(() => { hook = useUpdates(true); return null; }));
    expect(status).toHaveBeenCalledTimes(1);
    Object.defineProperty(opened.window.document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => { opened.window.document.dispatchEvent(new opened.window.Event("visibilitychange")); });
    await act(async () => { answer(managedAt(PC_RELEASE)); });
    expect(hook.status).toBeNull();
  });

  it("does not update after unmounting during an update request", async () => {
    let answer!: () => void;
    const pending = new Promise<void>((resolve) => { answer = resolve; });
    const opened = openPage();
    page = opened;
    const status = spyOn(api, "fetchUpdateStatus").mockResolvedValue(managedAt(PC_RELEASE));
    const notes = spyOn(api, "fetchInstalledNotes").mockReturnValue(new Promise(() => {}));
    const request = spyOn(api, "requestUpdate").mockReturnValue(pending);
    restore = () => { status.mockRestore(); notes.mockRestore(); request.mockRestore(); };
    let hook!: ReturnType<typeof useUpdates>;
    await opened.render(createElement(() => { hook = useUpdates(true); return null; }));
    let update!: Promise<void>;
    await act(async () => { update = hook.request({ command: "check" }); });
    await opened.close();
    page = null;
    await act(async () => { answer(); });
    await expect(update).resolves.toBeUndefined();
  });
});

describe("locked update errors", () => {
  let page: Page | null = null;
  let restore: (() => void) | null = null;

  afterEach(async () => {
    try { await page?.close(); } finally { restore?.(); page = null; restore = null; }
  });

  it("clears an error when a locked page becomes visible again", async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((_, fail) => { reject = fail; });
    const request = spyOn(api, "requestUpdate").mockReturnValue(pending);
    const status = spyOn(api, "fetchUpdateStatus").mockResolvedValue(managedAt(PC_RELEASE));
    const notes = spyOn(api, "fetchInstalledNotes").mockReturnValue(new Promise(() => {}));
    restore = () => { request.mockRestore(); status.mockRestore(); notes.mockRestore(); };
    const opened = openPage();
    page = opened;
    let enabled = true;
    let hook!: ReturnType<typeof useUpdates>;
    const Probe = () => { hook = useUpdates(enabled); return null; };
    await opened.render(createElement(Probe));
    const update = hook.request({ command: "check" });
    enabled = false;
    await act(async () => { await opened.render(createElement(Probe)); });
    await act(async () => { reject(new Error("update failed")); await update; });
    expect(hook.error).toBe("update failed");

    Object.defineProperty(opened.window.document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => { opened.window.document.dispatchEvent(new opened.window.Event("visibilitychange")); });
    Object.defineProperty(opened.window.document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => { opened.window.document.dispatchEvent(new opened.window.Event("visibilitychange")); });
    expect(hook.error).toBeNull();
  });
});

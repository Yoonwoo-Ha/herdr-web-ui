import { describe, expect, it } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerBrowser } from "./host.ts";
import type { ChromeDownloadState } from "../../shared/protocol.ts";
import { type ChromeDownloadService, handleServerBrowserRequest, SERVER_BROWSER_CHROME, SERVER_BROWSER_OWN } from "./routes.ts";
import type { OwnBrowsersAnswer } from "../../shared/browser-own.ts";

const kept = join(mkdtempSync(join(tmpdir(), "ovis-browser-results-")), "guid-1");
writeFileSync(kept, "the agent's report\n");
const browser = (enabled: boolean) => ({
  enabled,
  results: async () => [{ id: "G1", name: "report 1.txt", at: 1, bytes: 19, done: true, owner: "p1", agent: "claude" }],
  resultFile: async (id: string) => id === "G1" ? { path: kept, name: "report 1.txt" } : null,
  tabs: async () => [{ id: "T1", title: "Shop", address: "https://shop.example/", owner: "p1", agent: "claude" }],
  picture: async (id: string) => id === "T1" ? new Blob([new Uint8Array([0xff, 0xd8])], { type: "image/jpeg" }) : null,
  attached: { id: "ego", name: "ego lite" },
  front: async (id: string) => id === "T1",
}) as unknown as ServerBrowser;
const get = (path: string, from: ServerBrowser | null, method = "GET") => handleServerBrowserRequest(new Request(`http://pc${path}`, { method }), path, from);

describe("the person's own browser over HTTP", () => {
  it("brings an agent's window to the front, only one of an agent's tabs and only by POST", async () => {
    expect((await get("/api/browser/tabs/T1/front", browser(true), "POST")).status).toBe(204);
    expect((await get("/api/browser/tabs/T2/front", browser(true), "POST")).status).toBe(404);
    expect((await get("/api/browser/tabs/T1/front", browser(true))).status).toBe(405);
  });

  it("lists the browsers found and the one chosen, also while the Ovis browser is off", async () => {
    const answer: OwnBrowsersAnswer = { chosen: "ego", browsers: [{ id: "ego", name: "ego lite", state: "ready" }] };
    const asked = (method: string) => handleServerBrowserRequest(new Request(`http://pc${SERVER_BROWSER_OWN}`, { method }), SERVER_BROWSER_OWN, null, null, false, () => answer);
    expect(await (await asked("GET")).json()).toEqual(answer);
    expect((await asked("POST")).status).toBe(405);
    expect((await get(SERVER_BROWSER_OWN, null)).status).toBe(404);
  });
});

describe("the server browser's cards over HTTP", () => {
  it("answers with the agents' tabs and a tab's picture, never cached", async () => {
    const listed = await get("/api/browser/tabs", browser(true));
    expect(await listed.json()).toEqual({ tabs: [{ id: "T1", title: "Shop", address: "https://shop.example/", owner: "p1", agent: "claude" }], browser: "ego lite" });
    expect(listed.headers.get("cache-control")).toBe("no-store");
    const picture = await get("/api/browser/tabs/T1/picture", browser(true));
    expect(picture.headers.get("content-type")).toBe("image/jpeg");
    expect([...new Uint8Array(await picture.arrayBuffer())]).toEqual([0xff, 0xd8]);
  });

  it("lists the downloads and hands one over as an attachment, never as a page", async () => {
    expect(await (await get("/api/browser/results", browser(true))).json()).toEqual({ results: [{ id: "G1", name: "report 1.txt", at: 1, bytes: 19, done: true, owner: "p1", agent: "claude" }] });
    const file = await get("/api/browser/results/G1", browser(true));
    expect([file.headers.get("content-type"), file.headers.get("content-disposition"), file.headers.get("x-content-type-options")]).toEqual(["application/octet-stream", "attachment; filename*=UTF-8''report%201.txt", "nosniff"]);
    // its length is in the headers the relay carries, so a device refuses one too large to take through it before its bytes
    expect(file.headers.get("content-length")).toBe("19");
    expect(await file.text()).toBe("the agent's report\n");
    expect((await get("/api/browser/results/G2", browser(true))).status).toBe(404);
  });

  it("answers none where the PC runs no browser, or its setting is off, and nothing but reads", async () => {
    expect((await get("/api/browser/tabs", null)).status).toBe(404);
    expect((await get("/api/browser/tabs", browser(false))).status).toBe(404);
    expect((await get("/api/browser/tabs/T2/picture", browser(true))).status).toBe(404);
    expect((await get("/api/browser/tabs/..%2F/picture", browser(true))).status).toBe(404);
    expect((await get("/api/browser/tabs", browser(true), "POST")).status).toBe(405);
  });
});

describe("downloading Chrome for Testing over HTTP", () => {
  const chrome = (owner: boolean, method: string, download: ChromeDownloadService | null) =>
    handleServerBrowserRequest(new Request(`http://pc${SERVER_BROWSER_CHROME}`, { method }), SERVER_BROWSER_CHROME, null, download, owner);
  const service = () => {
    let started = 0;
    return { get started() { return started; }, state: { state: "idle" } as ChromeDownloadState, start: async () => { started += 1; } };
  };

  it("tells any device of the PC how it goes, and starts it for the PC's owner only", async () => {
    const download = service();
    expect(await (await chrome(false, "GET", download)).json()).toEqual({ state: "idle" });
    expect((await chrome(false, "POST", download)).status).toBe(403);
    expect(download.started).toBe(0);
    expect((await chrome(true, "POST", download)).status).toBe(202);
    expect(download.started).toBe(1);
    expect((await chrome(true, "DELETE", download)).status).toBe(405);
  });

  it("offers none where the PC has a browser of its own", async () => {
    expect((await chrome(true, "POST", null)).status).toBe(404);
  });
});

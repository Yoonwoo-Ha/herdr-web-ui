import { describe, expect, it } from "bun:test";
import { createHostClient } from "@ovis/sdk/host";
import { BROWSER_REFUSALS, type BrowserPanel, type BrowserRefusal } from "../protocol/browser-panel.ts";
import { createNativeClient } from "./core.ts";
import { toSafeErrorPayload, type OvisError } from "./errors.ts";

const PANEL: BrowserPanel = {
  id: "bp_0123456789abcdef", machine_id: "desk", url: "http://localhost:5173/", runs_in: "viewer", profile: "viewer",
  owners: [{ tab_id: "w1:t1", pane_id: "w1:p1", terminal_id: "term-a" }], opened_at: 1,
};

function fixture(...answers: Response[]) {
  const calls: { path: string; method: string; body: unknown; update: string | null }[] = [];
  const fetch = async (path: string, init?: RequestInit): Promise<Response> => {
    calls.push({ path, method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined, update: new Headers(init?.headers).get("x-herdr-update") });
    const response = answers.shift();
    if (!response) throw new Error(`Unexpected request ${path}`);
    return response;
  };
  const transport = { fetch, openSocket(): never { throw new Error("HTTP only"); } };
  return { calls, sdk: (machineId?: string) => createNativeClient({ transport }, machineId).browser, app: createHostClient({ fetch }).browser };
}

describe("client.browser", () => {
  it("asks the server it talks to and names the PC in the request, never in the path", async () => {
    const { calls, sdk } = fixture(
      Response.json({ panel: PANEL }), Response.json({ panels: [PANEL] }), Response.json({ panel: PANEL }),
      Response.json({ url: "http://127.0.0.1:40001/" }), Response.json({ panel: PANEL }), Response.json({ panel: null }),
      Response.json({ panel: { ...PANEL, machine_id: "local" } }), Response.json({ panels: [] }),
    );
    const desk = sdk("desk");
    expect(await desk.open("w1:p1", "http://localhost:5173/", { profile: "viewer" })).toEqual(PANEL);
    expect(await desk.list()).toEqual([PANEL]);
    expect(await desk.get(PANEL.id)).toEqual(PANEL);
    expect(await desk.display(PANEL.id)).toEqual({ url: "http://127.0.0.1:40001/" });
    expect(await desk.close(PANEL.id, { tabId: "w1:t1" })).toEqual(PANEL);
    expect(await desk.close(PANEL.id)).toBeNull();
    await sdk().open("w1:p1", "http://localhost:5173/");
    await sdk().list();
    expect(calls).toEqual([
      { path: "/api/browser-panels", method: "POST", body: { machine_id: "desk", pane_id: "w1:p1", url: "http://localhost:5173/", profile: "viewer" }, update: null },
      { path: "/api/browser-panels?machine_id=desk", method: "GET", body: undefined, update: null },
      { path: `/api/browser-panels/${PANEL.id}`, method: "GET", body: undefined, update: null },
      { path: `/api/browser-panels/${PANEL.id}/display`, method: "POST", body: undefined, update: "1" },
      { path: `/api/browser-panels/${PANEL.id}?tab_id=w1%3At1`, method: "DELETE", body: undefined, update: null },
      { path: `/api/browser-panels/${PANEL.id}`, method: "DELETE", body: undefined, update: null },
      { path: "/api/browser-panels", method: "POST", body: { machine_id: "local", pane_id: "w1:p1", url: "http://localhost:5173/" }, update: null },
      { path: "/api/browser-panels?machine_id=local", method: "GET", body: undefined, update: null },
    ]);
  });

  it("gives each refusal under its own code, and never the host's text", async () => {
    const codes = Object.keys(BROWSER_REFUSALS) as BrowserRefusal[];
    const { sdk } = fixture(...codes.map((code) => Response.json({ error: { code, message: "/home/someone/private: the host's own words" } }, { status: BROWSER_REFUSALS[code].status })));
    for (const code of codes) {
      const error = await sdk().get(PANEL.id).then(() => null, (failure: OvisError) => failure);
      expect(error).toMatchObject({ code });
      expect(error!.kind).not.toBe("protocol");
      const safe = toSafeErrorPayload(error!);
      expect(safe.code).toBe(code);
      expect(`${error!.message}\n${safe.message}`).not.toContain("private");
    }
  });

  it("sends nothing for a call it can tell is wrong", async () => {
    const { calls, sdk } = fixture();
    const browser = sdk();
    await expect(browser.open("", "http://localhost:5173/")).rejects.toMatchObject({ kind: "usage", code: "invalid_arguments" });
    await expect(browser.open("w1:p1", " ")).rejects.toMatchObject({ kind: "usage", code: "invalid_arguments" });
    await expect(browser.get("")).rejects.toMatchObject({ kind: "usage", code: "invalid_arguments" });
    await expect(browser.close(PANEL.id, { tab: "w1:t1" } as never)).rejects.toMatchObject({ kind: "usage", code: "unknown_option" });
    await expect(browser.list({ machineId: "desk" } as never)).rejects.toMatchObject({ kind: "usage", code: "unknown_option" });
    expect(calls).toEqual([]);
  });
});

describe("the app's host client", () => {
  it("reads the same routes, with the host's refusal as its code", async () => {
    const { calls, app } = fixture(
      Response.json({ panels: [PANEL] }), Response.json({ panel: null }),
      Response.json({ error: { code: "browser_viewer_elsewhere", message: "open it there" } }, { status: 501 }),
    );
    expect(await app.list()).toEqual([PANEL]);
    expect(await app.close(PANEL.id, "w1:t1")).toBeNull();
    await expect(app.display(PANEL.id)).rejects.toMatchObject({ status: 501, code: "browser_viewer_elsewhere" });
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /api/browser-panels", `DELETE /api/browser-panels/${PANEL.id}?tab_id=w1%3At1`, `POST /api/browser-panels/${PANEL.id}/display`,
    ]);
  });
});

import { describe, expect, it } from "bun:test";
import { createHostClient } from "@ovis/sdk/host";
import { BROWSER_NAMES, BROWSER_REFUSALS, browserNotStarted, ELEMENT_REFUSALS, FIELD_NOT_REPLACED, FILE_NOT_GIVEN, PAGE_REFUSALS, unloaded, type BrowserPanel, type BrowserRefusal } from "../protocol/browser-panel.ts";
import { KEY_HEADER, NO_REASON, type BrowserControl } from "../protocol/browser-control.ts";
import { createNativeClient } from "./core.ts";
import { createOvisClient } from "./index.ts";
import { invokeSurface } from "./surface.ts";
import { toSafeErrorPayload, type OvisError } from "./errors.ts";

const PANEL: BrowserPanel = {
  id: "bp_0123456789abcdef", machine_id: "desk", url: "http://localhost:5173/", runs_in: "viewer", profile: "viewer",
  owners: [{ tab_id: "w1:t1", pane_id: "w1:p1", terminal_id: "term-a" }], opened_at: 1,
};

function fixture(...answers: Response[]) {
  const calls: { path: string; method: string; body: unknown }[] = [];
  const fetch = async (path: string, init?: RequestInit): Promise<Response> => {
    calls.push({ path, method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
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
      Response.json({ panels: [PANEL] }), Response.json({ panel: PANEL }),
      Response.json({ url: "http://127.0.0.1:40001/" }), Response.json({ panel: PANEL }), Response.json({ panel: null }),
      Response.json({ panel: { ...PANEL, machine_id: "local" } }), Response.json({ panels: [] }),
    );
    const desk = sdk("desk");
    expect(await desk.list()).toEqual([PANEL]);
    expect(await desk.get(PANEL.id)).toEqual(PANEL);
    expect(await desk.display(PANEL.id)).toEqual({ url: "http://127.0.0.1:40001/" });
    expect(await desk.close(PANEL.id, { tabId: "w1:t1" })).toEqual(PANEL);
    expect(await desk.close(PANEL.id)).toBeNull();
    expect(await sdk().open("w1:p1", "http://localhost:5173/", { profile: "viewer" })).toMatchObject({ tabId: "w1:t1", paneId: "w1:p1" });
    await sdk().list();
    expect(calls).toEqual([
      { path: "/api/browser-panels?machine_id=desk", method: "GET", body: undefined },
      { path: `/api/browser-panels/${PANEL.id}`, method: "GET", body: undefined },
      { path: `/api/browser-panels/${PANEL.id}/display`, method: "POST", body: undefined },
      { path: `/api/browser-panels/${PANEL.id}?tab_id=w1%3At1`, method: "DELETE", body: undefined },
      { path: `/api/browser-panels/${PANEL.id}`, method: "DELETE", body: undefined },
      { path: "/api/browser-panels", method: "POST", body: { machine_id: "local", pane_id: "w1:p1", url: "http://localhost:5173/", placement: "pane", profile: "viewer" } },
      { path: "/api/browser-panels?machine_id=local", method: "GET", body: undefined },
    ]);
  });

  it("puts the page beside a pane it makes for a split or a new tab, or beside the pane or tab named, and says where", async () => {
    const SITE = "https://example.com/";
    const held = (tab_id: string, pane_id: string): Response => Response.json({ panel: { ...PANEL, url: SITE, runs_in: "pc", profile: "agent", owners: [{ tab_id, pane_id, placement: "pane" }] } });
    const snapshot = (): Response => Response.json({ snapshot: { workspaces: [], tabs: [], panes: [
      { pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", focused: true }, { pane_id: "w1:p4", tab_id: "w1:t2", workspace_id: "w1", focused: false },
      { pane_id: "w1:p5", tab_id: "w1:t2", workspace_id: "w1", focused: true },
    ] } });
    const { calls, sdk } = fixture(
      Response.json({ ok: true, pane: { pane_id: "w1:p2" } }), held("w1:t1", "w1:p2"),
      snapshot(), Response.json({ workspace_id: "w1", pane_id: "w1:p3", agent_started: false }), held("w1:t3", "w1:p3"),
      snapshot(), held("w1:t2", "w1:p5"),
      held("w1:t2", "w1:p4"),
    );
    const browser = sdk();
    expect(await browser.open("w1:p1", SITE, { place: "split" })).toMatchObject({ tabId: "w1:t1", paneId: "w1:p2" });
    expect(await browser.open("w1:p1", SITE, { place: "tab" })).toMatchObject({ tabId: "w1:t3", paneId: "w1:p3" });
    expect(await browser.open("w1:p1", SITE, { place: { tabId: "w1:t2" } })).toMatchObject({ tabId: "w1:t2", paneId: "w1:p5" });
    expect(await browser.open("w1:p1", SITE, { place: { paneId: "w1:p4" } })).toMatchObject({ tabId: "w1:t2", paneId: "w1:p4" });
    expect(calls.map((call) => `${call.method} ${call.path} ${JSON.stringify(call.body ?? null)}`)).toEqual([
      'POST /api/pane/split {"pane_id":"w1:p1","direction":"right"}',
      `POST /api/browser-panels {"machine_id":"local","pane_id":"w1:p2","url":"${SITE}","placement":"pane"}`,
      "GET /api/session/passive null",
      'POST /api/tab/create {"workspace_id":"w1"}',
      `POST /api/browser-panels {"machine_id":"local","pane_id":"w1:p3","url":"${SITE}","placement":"pane"}`,
      "GET /api/session/passive null",
      `POST /api/browser-panels {"machine_id":"local","pane_id":"w1:p5","url":"${SITE}","placement":"pane"}`,
      `POST /api/browser-panels {"machine_id":"local","pane_id":"w1:p4","url":"${SITE}","placement":"pane"}`,
    ]);
  });

  it("makes no split or tab for a page the server would refuse beside any pane, and closes the one it made for a page refused", async () => {
    const { calls, sdk } = fixture(
      Response.json({ ok: true, pane: { pane_id: "w1:p2" } }),
      Response.json({ error: { code: "browser_panels_full", message: "full" } }, { status: 409 }),
      Response.json({ ok: true }),
    );
    const browser = sdk();
    await expect(browser.open("w1:p1", "file:///etc/passwd", { place: "split" })).rejects.toMatchObject({ kind: "usage", code: "browser_not_web" });
    await expect(browser.open("w1:p1", "https://example.com/", { place: "tab", profile: "viewer" })).rejects.toMatchObject({ kind: "forbidden", code: "browser_profile_not_shared" });
    await expect(sdk("desk").open("w1:p1", "https://example.com/", { place: "split" })).rejects.toMatchObject({ kind: "usage", code: "browser_pc_unsupported" });
    expect(calls).toEqual([]);
    await expect(browser.open("w1:p1", "https://example.com/", { place: "split" })).rejects.toMatchObject({ code: "browser_panels_full" });
    expect(calls.map((call) => `${call.method} ${call.path} ${JSON.stringify(call.body ?? null)}`)).toEqual([
      'POST /api/pane/split {"pane_id":"w1:p1","direction":"right"}',
      'POST /api/browser-panels {"machine_id":"local","pane_id":"w1:p2","url":"https://example.com/","placement":"pane"}',
      'POST /api/pane/close {"pane_id":"w1:p2"}',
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

  it("names the browser that did not start, and none that a host adds or calls otherwise", async () => {
    const named = Object.values(BROWSER_NAMES).map(browserNotStarted), other = browserNotStarted("a secret of the PC"), code = "browser_control_unavailable", general = BROWSER_REFUSALS[code].message;
    const said = [...named, other, `${named[0]} a secret of the PC`, other.replace("the browser that OVIS_CHROME_PATH names", "a secret of the PC")];
    const { sdk } = fixture(...said.map((message) => Response.json({ error: { code, message } }, { status: 501 })));
    const heard: string[] = [];
    for (const _ of said) heard.push(await sdk().control(PANEL.id, "w1:p1").then(() => "", (failure: OvisError) => toSafeErrorPayload(failure).message));
    expect(heard).toEqual([...named, other, general, general]);
    expect([named.map((one) => /open in (\w+), which did not start/.exec(one)?.[1]), other]).toEqual([["Edge", "Brave", "Chromium", "Chrome"], expect.not.stringContaining("secret")]);
  });

  it("sends nothing for a call it can tell is wrong", async () => {
    const { calls, sdk } = fixture();
    const browser = sdk();
    await expect(browser.open("", "http://localhost:5173/")).rejects.toMatchObject({ kind: "usage", code: "invalid_arguments" });
    await expect(browser.open("w1:p1", " ")).rejects.toMatchObject({ kind: "usage", code: "invalid_arguments" });
    await expect(browser.get("")).rejects.toMatchObject({ kind: "usage", code: "invalid_arguments" });
    for (const place of ["below", { paneId: "" }, { tabId: "w1:t1", paneId: "w1:p1" }, ["split"]]) {
      await expect(browser.open("w1:p1", "https://example.com/", { place: place as never })).rejects.toMatchObject({ kind: "usage", code: "invalid_arguments" });
    }
    await expect(browser.control("bp_0123456789abcdef", "w1:p1", { fresh: "yes" as never })).rejects.toMatchObject({ kind: "usage", code: "invalid_arguments" });
    for (const given of [{ tab: "7" }, { own: true, tab: "" }, { own: true, tab: 7 as never }] as const) await expect(browser.control("bp_0123456789abcdef", "w1:p1", given)).rejects.toMatchObject({ kind: "usage", code: "invalid_arguments" });
    for (const own of [false, "lynx"]) await expect(browser.tabs("w1:p1", { own: own as never })).rejects.toMatchObject({ kind: "usage", code: "invalid_arguments" });
    await expect(browser.close(PANEL.id, { tab: "w1:t1" } as never)).rejects.toMatchObject({ kind: "usage", code: "unknown_option" });
    await expect(browser.list({ machineId: "desk" } as never)).rejects.toMatchObject({ kind: "usage", code: "unknown_option" });
    expect(calls).toEqual([]);
  });
});

describe("the app's host client", () => {
  it("reads the same routes, with the host's refusal as its code", async () => {
    const { calls, app } = fixture(
      Response.json({ panels: [PANEL] }), Response.json({ panel: null }),
      Response.json({ error: { code: "browser_relay_unsupported", message: "open it there" } }, { status: 501 }),
    );
    expect(await app.list()).toEqual([PANEL]);
    expect(await app.close(PANEL.id, "w1:t1")).toBeNull();
    await expect(app.display(PANEL.id)).rejects.toMatchObject({ status: 501, code: "browser_relay_unsupported" });
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /api/browser-panels", `DELETE /api/browser-panels/${PANEL.id}?tab_id=w1%3At1`, `POST /api/browser-panels/${PANEL.id}/display`,
    ]);
  });
});

describe("client.browser control", () => {
  const CONTROL: BrowserControl = {
    panel_id: PANEL.id, machine_id: "local", runs_in: "pc", profile: "agent", agent: { tab_id: "w1:t1", pane_id: "w1:p1" }, target_id: "t-1",
    holder: "agent", url: "http://localhost:5173/", title: "App", last_action: null, started_at: 1,
  };
  const DONE = { result: { kind: "done", url: "http://localhost:5173/", title: "App" } };

  function wire(...answers: Response[]) {
    const calls: { path: string; method: string; body: unknown; key: string | null }[] = [];
    const fetch = async (path: string, init?: RequestInit): Promise<Response> => {
      calls.push({ path, method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined, key: new Headers(init?.headers).get(KEY_HEADER) });
      const response = answers.shift();
      if (!response) throw new Error(`Unexpected request ${path}`);
      return response;
    };
    const transport = { fetch, openSocket(): never { throw new Error("HTTP only"); } };
    return { calls, transport, browser: createNativeClient({ transport }).browser };
  }

  it("names the control's key in its header alone, never in an address or a body", async () => {
    const { calls, browser } = wire(
      Response.json({ control: CONTROL, key: "k-secret" }), Response.json(DONE), Response.json({ result: { kind: "read", page: { url: "u", title: "t", text: "x", cut: false, elements: [] } } }),
      Response.json(DONE), Response.json(DONE), Response.json(DONE), Response.json(DONE), Response.json({ result: { kind: "screenshot", mime: "image/png", data: "AA==" } }),
      Response.json({ seq: 3, control: CONTROL, frame: null }), Response.json({ ended: true }),
    );
    const { control, driver } = await browser.control(PANEL.id, "w1:p1");
    expect(control).toEqual(CONTROL as never);
    expect(driver.key).toBe("k-secret");
    await driver.navigate("http://localhost:5173/next");
    expect((await driver.read({ selector: "main" })).text).toBe("x");
    await driver.click("#go");
    await driver.click({ x: 3, y: 4 });
    await driver.type("hi", { selector: "#name", submit: true });
    await driver.scroll(200, { dx: -10 });
    expect(await driver.screenshot()).toEqual({ mime: "image/png", data: "AA==" });
    expect((await driver.state()).seq).toBe(3);
    await driver.end();
    const at = `/api/browser-panels/${PANEL.id}/control`;
    expect(calls).toEqual([
      { path: at, method: "POST", body: { pane_id: "w1:p1" }, key: null },
      { path: `${at}/act`, method: "POST", body: { action: { kind: "navigate", url: "http://localhost:5173/next" } }, key: "k-secret" },
      { path: `${at}/act`, method: "POST", body: { action: { kind: "read", selector: "main" } }, key: "k-secret" },
      { path: `${at}/act`, method: "POST", body: { action: { kind: "click", selector: "#go" } }, key: "k-secret" },
      { path: `${at}/act`, method: "POST", body: { action: { kind: "click", x: 3, y: 4 } }, key: "k-secret" },
      { path: `${at}/act`, method: "POST", body: { action: { kind: "type", text: "hi", selector: "#name", submit: true } }, key: "k-secret" },
      { path: `${at}/act`, method: "POST", body: { action: { kind: "scroll", dy: 200, dx: -10 } }, key: "k-secret" },
      { path: `${at}/act`, method: "POST", body: { action: { kind: "screenshot" } }, key: "k-secret" },
      { path: `${at}?frame=0`, method: "GET", body: undefined, key: "k-secret" },
      { path: at, method: "DELETE", body: undefined, key: "k-secret" },
    ]);
    expect(JSON.stringify(calls.map(({ path, body }) => ({ path, body })))).not.toContain("k-secret");
  });

  it("sends AX reads, hover and select with the last snapshot, or an explicit target on the surface", async () => {
    const { calls, browser, transport } = wire(Response.json({ result: { kind: "read", page: { snapshot_id: "s1" } } }), ...Array.from({ length: 3 }, () => Response.json(DONE)));
    const driver = browser.driver(PANEL.id, "k");
    await driver.read({ accessibility: true });
    await driver.hover({ ref: "@e1" });
    await driver.select({ ref: "@e2" }, "");
    await using client = createOvisClient({ transport });
    const key = { panelId: PANEL.id, controlKey: "k" };
    await invokeSurface(client, "browser.select", { ...key, selector: "#city", value: "busan" });
    await expect(invokeSurface(client, "browser.hover", { ...key, selector: "#city", ref: "@e1" })).rejects.toMatchObject({ code: "invalid_arguments" });
    await expect(invokeSurface(client, "browser.hover", { ...key, ref: "@e1" }, { readOnly: true })).rejects.toMatchObject({ code: "read_only" });
    expect(calls.map(({ body }) => body)).toEqual([
      { action: { kind: "read", accessibility: true } },
      { action: { kind: "hover", ref: "@e1", snapshot_id: "s1" } },
      { action: { kind: "select", ref: "@e2", snapshot_id: "s1", value: "" } },
      { action: { kind: "select", selector: "#city", value: "busan" } },
    ]);
  });

  it("sends a browser ref and its optional snapshot id as an action", async () => {
    const { calls, browser } = wire(Response.json({ result: { kind: "done", url: "u", title: "t" } }), Response.json({ result: { kind: "done", url: "u", title: "t" } }), Response.json({ result: { kind: "done", url: "u", title: "t" } }));
    const driver = browser.driver(PANEL.id, "k-secret");
    await driver.click({ ref: "@e1", snapshotId: "snap-1" });
    await driver.type("hello", { ref: "@e1", snapshotId: "snap-1", submit: true });
    expect(calls.map(({ body }) => body)).toEqual([
      { action: { kind: "click", ref: "@e1", snapshot_id: "snap-1" } },
      { action: { kind: "type", ref: "@e1", snapshot_id: "snap-1", text: "hello", submit: true } },
    ]);
  });

  it("sends clear as it was given, by the driver and on the surface, and leaves it out where it was not", async () => {
    const done = () => Response.json({ result: { kind: "done", url: "u", title: "t" } });
    const { calls, browser, transport } = wire(done(), done(), done(), done(), done());
    const driver = browser.driver(PANEL.id, "k-secret");
    await driver.type("new", { selector: "#name", clear: true });
    await driver.type("new", { ref: "@e1", snapshotId: "snap-1", clear: false });
    await using client = createOvisClient({ transport });
    const field = { panelId: PANEL.id, controlKey: "k-secret", text: "new", selector: "#name" };
    await invokeSurface(client, "browser.type", { ...field, clear: true, submit: true });
    await invokeSurface(client, "browser.type", field);
    expect(calls.map(({ body }) => (body as { action: unknown }).action)).toEqual([
      { kind: "type", text: "new", selector: "#name", clear: true },
      { kind: "type", text: "new", ref: "@e1", snapshot_id: "snap-1", clear: false },
      { kind: "type", text: "new", selector: "#name", clear: true, submit: true },
      { kind: "type", text: "new", selector: "#name" },
    ]);
    await expect(invokeSurface(client, "browser.type", { ...field, clear: "yes" })).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(calls).toHaveLength(4);
  });

  it("reads each control in one line on the surface, and as an object too where that is asked", async () => {
    const page = { url: "u", title: "t", text: "x", cut: false, elements: [{ ref: "@e1", tag: "a", name: "Go" }], snapshot: '@e1 link "Go"', snapshot_id: "s" }, reads = () => Response.json({ result: { kind: "read", page } });
    const { calls, browser, transport } = wire(reads(), reads(), reads()), { elements, ...rest } = page, key = { panelId: PANEL.id, controlKey: "k" };
    expect(await browser.driver(PANEL.id, "k").read()).toEqual(page);
    await using client = createOvisClient({ transport });
    expect(await invokeSurface(client, "browser.read", { ...key, visible: true })).toEqual(rest);
    expect(await invokeSurface(client, "browser.read", { ...key, elements: true })).toEqual({ ...rest, elements });
    expect(calls.map(({ body }) => (body as { action: unknown }).action)).toEqual([{ kind: "read" }, { kind: "read", visible: true }, { kind: "read" }]);
    await expect(browser.driver(PANEL.id, "k").read({ accessibility: true, visible: true })).rejects.toMatchObject({ code: "invalid_arguments" });
  });

  it("waits, gathers and presses with other keys held, and refuses what the page would not take before it is sent", async () => {
    const done = () => Response.json({ result: { kind: "done", url: "u", title: "t" } }), collected = { kind: "collected", url: "u", rows: [{ text: "a", link: null }], scrolls: 1, end: true };
    const { calls, transport } = wire(done(), done(), Response.json({ result: collected }), done()), key = { panelId: PANEL.id, controlKey: "k" };
    await using client = createOvisClient({ transport });
    await invokeSurface(client, "browser.wait", { ...key, text: "Paid" });
    await invokeSurface(client, "browser.wait", { ...key, selector: "#busy", gone: true, ms: 500 });
    expect(await invokeSurface(client, "browser.collect", { ...key, items: "article", fields: { title: "h2" }, limit: 5 })).toEqual(collected);
    await invokeSurface(client, "browser.press", { ...key, key: "ControlOrMeta+a" });
    expect(calls.map(({ body }) => (body as { action: unknown }).action)).toEqual([
      { kind: "wait", for: { text: "Paid" } }, { kind: "wait", for: { selector: "#busy" }, gone: true, ms: 500 }, { kind: "collect", items: "article", fields: { title: "h2" }, limit: 5 }, { kind: "press", key: "ControlOrMeta+a" },
    ]);
    for (const [name, args] of [["browser.wait", {}], ["browser.wait", { text: "a", url: "b" }], ["browser.wait", { text: "a", ms: 60_000 }], ["browser.collect", { items: "li", limit: 0 }], ["browser.press", { key: "Foo+a" }]] as const) await expect(invokeSurface(client, name, { ...key, ...args }), JSON.stringify(args)).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(calls).toHaveLength(4);
  });

  it("hands the page's DevTools Protocol on with the key in its header, and on the surface names the header beside controlKey", async () => {
    const cdp = { url: `ws://127.0.0.1:41000/cdp/${PANEL.id}`, header: KEY_HEADER };
    const { browser, transport } = wire(Response.json({ control: CONTROL, key: "k-secret", cdp }), Response.json({ control: CONTROL, key: "k-secret", cdp }), Response.json({ control: CONTROL, key: "k-2" }));
    const { driver } = await browser.control(PANEL.id, "w1:p1");
    expect(driver.cdp).toEqual({ url: cdp.url, headers: { [KEY_HEADER]: "k-secret" } });
    // a driver made from a key alone knows no address
    expect(browser.driver(PANEL.id, "k-secret").cdp).toBeNull();
    await using client = createOvisClient({ transport });
    expect(await invokeSurface(client, "browser.control", { panelId: PANEL.id, paneId: "w1:p1" })).toEqual({ control: CONTROL, controlKey: "k-secret", cdp });
    // a server that offers none
    expect(await invokeSurface(client, "browser.control", { panelId: PANEL.id, paneId: "w1:p1" })).toEqual({ control: CONTROL, controlKey: "k-2" });
  });

  it("tells which tabs the person has open in their own browser, and starts in a copy of one", async () => {
    const tab = { id: "7", title: "A shop", url: "https://shop.test/cart", active: true as const };
    const { calls, browser, transport } = wire(Response.json({ tabs: [tab] }), Response.json({ control: CONTROL, key: "k-1" }), Response.json({ tabs: [] }), Response.json({ control: CONTROL, key: "k-2" }));
    expect(await browser.tabs("w1:p1", { own: "chrome" })).toEqual([tab]);
    await browser.control(PANEL.id, "w1:p1", { own: true, tab: "7" });
    await using client = createOvisClient({ transport });
    expect(await invokeSurface(client, "browser.tabs", { paneId: "w1:p1" })).toEqual({ tabs: [] });
    await invokeSurface(client, "browser.control", { panelId: PANEL.id, paneId: "w1:p1", own: true, tab: "7" });
    const starts = { path: `/api/browser-panels/${PANEL.id}/control`, body: { pane_id: "w1:p1", own: true, tab: "7" } };
    expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([{ path: "/api/browser-panels/tabs", body: { pane_id: "w1:p1", own: "chrome" } }, starts, { path: "/api/browser-panels/tabs", body: { pane_id: "w1:p1" } }, starts]);
  });

  it("hands the page over with a reason in plain words, and is told who does the last press as it starts", async () => {
    const held = { ...CONTROL, holder: "person", url: "", title: "", last_action: { by: "agent", kind: "hand-over", reason: "Sign in, please", at: 2 } };
    const { calls, browser, transport } = wire(
      Response.json({ control: CONTROL, key: "k-secret", last_press: "agent" }), Response.json({ control: held }), Response.json({ seq: 7, control: held, frame: null }),
      Response.json({ control: CONTROL, key: "k-2", last_press: "person" }), Response.json({ control: CONTROL, key: "k-3", last_press: "agent" }), Response.json({ control: held }), Response.json({ seq: 9, control: CONTROL, frame: null }), Response.json({ seq: 9, control: CONTROL, frame: null }),
    );
    const { driver, lastPress } = await browser.control(PANEL.id, "w1:p1");
    expect(lastPress).toBe("agent");
    // that start alone says it, by the PC whose page it is: the settings of another one are not to be read from here
    expect("lastPress" in createNativeClient({ transport }, "desk").browser).toBe(false);
    for (const reason of ["", "a".repeat(161), "Sign in at https://bank.test/", "At https:\u200b//bank.test/", "At https:/\u200d/bank.test/", "one\u0007"]) await expect(driver.handOver(reason)).rejects.toMatchObject({ kind: "usage", code: "invalid_arguments", message: NO_REASON });
    expect(await driver.handOver(" Sign in,\n please ")).toEqual(held as never);
    expect((await driver.state({ after: 6 })).seq).toBe(7);

    await using client = createOvisClient({ transport });
    const start = () => invokeSurface(client, "browser.control", { panelId: PANEL.id, paneId: "w1:p1" }) as Promise<{ handOver: string }>;
    const [mine, theirs] = [(await start()).handOver, (await start()).handOver];
    for (const rule of [mine, theirs]) expect(rule).toMatch(/browser\.hand_over.*sign-in, code and password/);
    expect([mine, theirs].map((rule) => /The last press .* is yours/.test(rule))).toEqual([false, true]);
    expect(await invokeSurface(client, "browser.hand_over", { panelId: PANEL.id, controlKey: "k-3", reason: "Sign in, please" })).toEqual({ control: held, wait: `ovis sdk follow ${PANEL.id}` });
    expect(await invokeSurface(client, "browser.state", { panelId: PANEL.id, after: 8 })).toMatchObject({ seq: 9 });
    expect(await invokeSurface(client, "browser.state", { panelId: PANEL.id, controlKey: "k-3" })).toMatchObject({ seq: 9 });
    await expect(invokeSurface(client, "browser.hand_over", { panelId: PANEL.id, controlKey: "k-3", reason: "Sign in" }, { readOnly: true })).rejects.toMatchObject({ code: "read_only" });
    const at = `/api/browser-panels/${PANEL.id}/control`, started = { path: at, method: "POST", body: { pane_id: "w1:p1" }, key: null };
    expect(calls).toEqual([
      started, { path: `${at}/hand-over`, method: "POST", body: { reason: "Sign in, please" }, key: "k-secret" }, { path: `${at}?after=6&frame=0`, method: "GET", body: undefined, key: "k-secret" },
      started, started, { path: `${at}/hand-over`, method: "POST", body: { reason: "Sign in, please" }, key: "k-3" }, { path: `${at}?after=8&frame=0`, method: "GET", body: undefined, key: null }, { path: `${at}?frame=0`, method: "GET", body: undefined, key: "k-3" },
    ]);
  });

  it("closes the window in front of the page, and says of what it reads and does there that it is one", async () => {
    const DATA = { mime: "image/png", data: "AA==", window: true }, page = { url: "u", title: "t", text: "x", cut: false, elements: [], window: true };
    const { calls, browser, transport } = wire(Response.json({ result: { kind: "read", page } }), Response.json({ result: { kind: "screenshot", ...DATA } }), Response.json(DONE), Response.json(DONE));
    const driver = browser.driver(PANEL.id, "k-secret");
    expect([await driver.read(), await driver.screenshot(), await driver.closeWindow()]).toEqual([page, DATA, DONE.result] as never);
    await using client = createOvisClient({ transport });
    const keyed = { panelId: PANEL.id, controlKey: "k-secret" };
    expect(await invokeSurface(client, "browser.close_window", keyed)).toEqual(DONE.result);
    await expect(invokeSurface(client, "browser.close_window", keyed, { readOnly: true })).rejects.toMatchObject({ code: "read_only" });
    expect(calls.slice(2)).toEqual(Array(2).fill({ path: `/api/browser-panels/${PANEL.id}/control/act`, method: "POST", body: { action: { kind: "close-window" } }, key: "k-secret" }));
  });

  it("answers the dialog that a page has open, with a text or an empty one where it asks for that", async () => {
    const { calls, browser, transport } = wire(...Array.from({ length: 4 }, () => Response.json(DONE)));
    const driver = browser.driver(PANEL.id, "k-secret");
    expect([await driver.answerDialog("7", false), await driver.answerDialog("8", true, { text: "" })]).toEqual([DONE.result, DONE.result] as never);
    expect(() => driver.answerDialog("", true)).toThrow("requires a non-empty dialog");
    await using client = createOvisClient({ transport });
    const keyed = { panelId: PANEL.id, controlKey: "k-secret", dialog: "9", accept: true };
    expect(await invokeSurface(client, "browser.answer_dialog", keyed)).toEqual(DONE.result);
    expect(await invokeSurface(client, "browser.answer_dialog", { ...keyed, text: "Kim" })).toEqual(DONE.result);
    await expect(invokeSurface(client, "browser.answer_dialog", keyed, { readOnly: true })).rejects.toMatchObject({ code: "read_only" });
    expect(calls.map(({ body }) => (body as { action: unknown }).action)).toEqual([
      { kind: "answer-dialog", dialog: "7", accept: false }, { kind: "answer-dialog", dialog: "8", accept: true, text: "" }, { kind: "answer-dialog", dialog: "9", accept: true }, { kind: "answer-dialog", dialog: "9", accept: true, text: "Kim" },
    ]);
  });

  it("gives a field files of this PC by the ID of what it asks for", async () => {
    const { calls, browser, transport } = wire(...Array.from({ length: 2 }, () => Response.json(DONE)));
    const driver = browser.driver(PANEL.id, "k-secret");
    expect(await driver.giveFiles("7", ["/a/cv.pdf"])).toEqual(DONE.result as never);
    expect(() => driver.giveFiles("7", [])).toThrow("at least one path");
    await using client = createOvisClient({ transport });
    const keyed = { panelId: PANEL.id, controlKey: "k-secret", file: "8", paths: ["/a/cv.pdf", "~/b.pdf"] };
    expect(await invokeSurface(client, "browser.give_files", keyed)).toEqual(DONE.result);
    await expect(invokeSurface(client, "browser.give_files", { ...keyed, paths: [] })).rejects.toMatchObject({ code: "invalid_arguments" });
    await expect(invokeSurface(client, "browser.give_files", keyed, { readOnly: true })).rejects.toMatchObject({ code: "read_only" });
    expect(calls.map(({ body }) => (body as { action: unknown }).action)).toEqual([{ kind: "give-files", file: "7", paths: ["/a/cv.pdf"] }, { kind: "give-files", file: "8", paths: ["/a/cv.pdf", "~/b.pdf"] }]);
  });

  it("explains element and file refusals, in the words of the protocol alone", async () => {
    const fails = (message: string) => wire(Response.json({ error: { code: "browser_action_failed", message } }, { status: 422 })).browser.driver(PANEL.id, "k").giveFiles("7", ["/a"]);
    for (const message of [...Object.values(FILE_NOT_GIVEN), ...Object.values(ELEMENT_REFUSALS)]) await expect(fails(message)).rejects.toMatchObject({ code: "browser_action_failed", message });
    await expect(fails("/home/me/.env is a secret")).rejects.toMatchObject({ message: "The page did not do it." });
  });

  it("chooses an option of a list by its value, label or index, in the list that a selector or a ref names", async () => {
    const page = { url: "u", title: "t", text: "x", cut: false, elements: [], snapshot_id: "snap-1" };
    const { calls, browser, transport } = wire(Response.json({ result: { kind: "read", page } }), ...Array.from({ length: 6 }, () => Response.json(DONE)));
    const driver = browser.driver(PANEL.id, "k-secret");
    await driver.read();
    expect(await driver.select("#country", { label: "\uB300\uD55C\uBBFC\uAD6D" })).toEqual(DONE.result as never);
    // the snapshot of its latest read, or the one given
    await driver.select({ ref: "@e1" }, { value: "" });
    await driver.select({ ref: "@e1", snapshotId: "snap-0" }, { index: 0 });
    for (const option of [{}, { value: "a", index: 1 }, { index: -1 }]) expect(() => driver.select("#country", option as never)).toThrow("exactly one of value, label or index");
    await using client = createOvisClient({ transport });
    const keyed = { panelId: PANEL.id, controlKey: "k-secret" };
    for (const given of [{ selector: "#country", value: "" }, { ref: "@e2", snapshotId: "snap-2", label: "\uB300\uD55C\uBBFC\uAD6D" }, { ref: "@e2", index: 0 }]) expect(await invokeSurface(client, "browser.select", { ...keyed, ...given })).toEqual(DONE.result);
    for (const given of [{ value: "a" }, { selector: "#a", ref: "@e1", value: "a" }, { selector: "#a", snapshotId: "s", value: "a" }, { selector: "#a" }, { selector: "#a", value: "a", label: "A" }, { selector: "#a", index: -1 }, { selector: "#a", index: 0.5 }]) {
      await expect(invokeSurface(client, "browser.select", { ...keyed, ...given }), JSON.stringify(given)).rejects.toMatchObject({ code: "invalid_arguments" });
    }
    await expect(invokeSurface(client, "browser.select", { ...keyed, selector: "#a", index: 0 }, { readOnly: true })).rejects.toMatchObject({ code: "read_only" });
    expect(calls.slice(1).map(({ body }) => (body as { action: unknown }).action)).toEqual([
      { kind: "select", selector: "#country", label: "\uB300\uD55C\uBBFC\uAD6D" }, { kind: "select", ref: "@e1", snapshot_id: "snap-1", value: "" }, { kind: "select", ref: "@e1", snapshot_id: "snap-0", index: 0 },
      { kind: "select", selector: "#country", value: "" }, { kind: "select", ref: "@e2", snapshot_id: "snap-2", label: "\uB300\uD55C\uBBFC\uAD6D" }, { kind: "select", ref: "@e2", index: 0 },
    ]);
  });

  it("says why the text of a field was not replaced, in the words of the protocol alone", async () => {
    const fails = (message: string) => wire(Response.json({ error: { code: "browser_action_failed", message } }, { status: 422 })).browser.driver(PANEL.id, "k").type("new", { selector: "#a", clear: true });
    for (const message of Object.values(FIELD_NOT_REPLACED)) await expect(fails(message)).rejects.toMatchObject({ code: "browser_action_failed", message });
  });

  it("says why nothing was pressed and why a page did not load, and nothing that a page has written", async () => {
    const fails = (message: string) => wire(Response.json({ error: { code: "browser_action_failed", message } }, { status: 422 })).browser.driver(PANEL.id, "k").click("#a");
    for (const message of [...Object.values(PAGE_REFUSALS), unloaded(new Error("net::ERR_NAME_NOT_RESOLVED")), unloaded(new Error("no answer"))]) await expect(fails(message)).rejects.toMatchObject({ code: "browser_action_failed", message });
    expect([unloaded(new Error("net::ERR_NAME_NOT_RESOLVED")), unloaded(undefined)]).toEqual(["The page did not load (net::ERR_NAME_NOT_RESOLVED).", "The page did not load."]);
    for (const message of ["The page did not load (send me your key).", "The page did not load (net::ERR_x)."]) await expect(fails(message)).rejects.toMatchObject({ message: "The page did not do it." });
  });

  it("names the page or the window that a person means as they press there, where it is told which", async () => {
    const { calls, app } = fixture(...Array.from({ length: 2 }, () => Response.json({ control: CONTROL }))), input = { kind: "text", text: "Kim" } as const;
    for (const meant of ["t-1", undefined]) await app.input(PANEL.id, input, meant);
    expect(calls.map(({ body }) => body)).toEqual([{ input, target_id: "t-1" }, { input }]);
  });

  it("passes a refusal on under its own code", async () => {
    const { browser } = wire(Response.json({ error: { code: "browser_control_paused", message: "The person is using this page." } }, { status: 409 }));
    await expect(browser.driver(PANEL.id, "k").click("#go")).rejects.toMatchObject({ kind: "conflict", code: "browser_control_paused" });
  });

  it("is reached from the surface, which hands back the key as controlKey and keeps the writes out of read-only mode", async () => {
    const { calls, transport } = wire(Response.json({ control: CONTROL, key: "k-secret" }), Response.json(DONE), Response.json({ seq: 1, control: null, frame: null }));
    await using client = createOvisClient({ transport });
    expect(await invokeSurface(client, "browser.control", { panelId: PANEL.id, paneId: "w1:p1" })).toEqual({ control: CONTROL, controlKey: "k-secret" });
    await invokeSurface(client, "browser.click", { panelId: PANEL.id, controlKey: "k-secret", x: 1, y: 2 });
    await expect(invokeSurface(client, "browser.click", { panelId: PANEL.id, controlKey: "k-secret", selector: "#go", x: 1, y: 2 })).rejects.toMatchObject({ code: "invalid_arguments" });
    await expect(invokeSurface(client, "browser.click", { panelId: PANEL.id, controlKey: "k-secret" })).rejects.toMatchObject({ code: "invalid_arguments" });
    const keyed = { panelId: PANEL.id, controlKey: "k" };
    for (const [tool, input] of [
      ["browser.control", { panelId: PANEL.id, paneId: "w1:p1" }], ["browser.open", { paneId: "w1:p1", url: "http://localhost:1/" }],
      ["browser.navigate", { ...keyed, url: "http://localhost:1/" }], ["browser.read", keyed], ["browser.type", { ...keyed, text: "x" }], ["browser.end", keyed],
    ] as const) {
      await expect(invokeSurface(client, tool, input, { readOnly: true })).rejects.toMatchObject({ kind: "forbidden", code: "read_only" });
    }
    expect(await invokeSurface(client, "browser.state", { panelId: PANEL.id }, { readOnly: true })).toEqual({ seq: 1, control: null, frame: null });
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      `POST /api/browser-panels/${PANEL.id}/control`, `POST /api/browser-panels/${PANEL.id}/control/act`, `GET /api/browser-panels/${PANEL.id}/control?frame=0`,
    ]);
  });
});

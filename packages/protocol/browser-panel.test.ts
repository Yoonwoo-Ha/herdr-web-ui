import { describe, expect, it } from "bun:test";
import { browserPanelPort, browserPanelUrl, forwardedPanelUrl, isLocalhostPage, ownersLeft, type BrowserPanelOwner } from "./browser-panel.ts";

describe("browserPanelUrl", () => {
  it.each([
    ["http://localhost:5173", "http://localhost:5173/"],
    ["http://LOCALHOST:5173/app?x=1#top", "http://localhost:5173/app?x=1#top"],
    ["https://docs.localhost:8443/", "https://docs.localhost:8443/"],
    ["http://127.0.0.1:3000/", "http://127.0.0.1:3000/"],
    ["http://0.0.0.0:3000/", "http://0.0.0.0:3000/"],
    ["http://[::1]:3000/", "http://[::1]:3000/"],
    ["http://localhost/", "http://localhost/"],
  ])("takes the PC's own loopback address %p, as a localhost page", (given, kept) => {
    expect(browserPanelUrl(given)).toBe(kept);
    expect(isLocalhostPage(kept)).toBe(true);
  });

  it.each([
    ["https://example.com", "https://example.com/"],
    ["http://192.168.1.20:3000/", "http://192.168.1.20:3000/"],
    ["http://desk.example.ts.net:3000/a?b=1", "http://desk.example.ts.net:3000/a?b=1"],
    ["http://localhost.example.com:3000/", "http://localhost.example.com:3000/"],
  ])("takes any other web address %p, as a site", (given, kept) => {
    expect(browserPanelUrl(given)).toBe(kept);
    expect(isLocalhostPage(kept)).toBe(false);
  });

  it.each([
    "http://user:secret@example.com/",
    "http://user@localhost:3000/",
    "ftp://localhost:3000/",
    "file:///etc/passwd",
    "chrome://settings",
    "javascript:alert(1)",
    "data:text/html,<p>x</p>",
    "localhost:3000",
    "http://",
    `https://example.com/${"a".repeat(2048)}`,
  ])("refuses %p, which is no web page a panel shows to everyone who sees it", (given) => {
    expect(browserPanelUrl(given)).toBeNull();
  });

  it("measures an address as it is kept, so one it takes reads back as itself after a restart", () => {
    expect(browserPanelUrl(`http://localhost:5173/${"é".repeat(400)}`)).toBeNull();
    const kept = browserPanelUrl(`http://localhost:5173/${"é".repeat(300)}`);
    expect(kept).not.toBeNull();
    expect(browserPanelUrl(kept!)).toBe(kept);
  });

});

describe("a panel's port and its forward", () => {
  it("reads the port, the scheme's own where the address names none", () => {
    expect(browserPanelPort("http://localhost:5173/")).toBe(5173);
    expect(browserPanelPort("http://localhost/")).toBe(80);
    expect(browserPanelPort("https://localhost/")).toBe(443);
  });

  it("keeps the scheme, path, query and fragment at the forwarded port", () => {
    expect(forwardedPanelUrl("https://localhost:8443/app/?tab=2#log", "127.0.0.1", 41234)).toBe("https://127.0.0.1:41234/app/?tab=2#log");
    expect(forwardedPanelUrl("http://localhost/", "127.0.0.1", 41234)).toBe("http://127.0.0.1:41234/");
  });
});

describe("ownersLeft", () => {
  const owner: BrowserPanelOwner = { tab_id: "w1:t1", pane_id: "w1:p1", terminal_id: "term-a" };
  const pane = (pane_id: string, tab_id: string, terminal_id: string) => ({ pane_id, tab_id, terminal_id });

  it("keeps an owner whose pane is where it was", () => {
    expect(ownersLeft([owner], "life-1", { lifetime: "life-1", panes: [pane("w1:p1", "w1:t1", "term-a")] })).toEqual([owner]);
  });

  it("follows the pane's terminal to the tab herdr moved it to", () => {
    expect(ownersLeft([owner], "life-1", { lifetime: "life-1", panes: [pane("w2:p4", "w2:t3", "term-a")] }))
      .toEqual([{ tab_id: "w2:t3", pane_id: "w2:p4", terminal_id: "term-a" }]);
  });

  it("leaves none under another herdr, whose IDs were given out again", () => {
    expect(ownersLeft([owner], "life-1", { lifetime: "life-2", panes: [pane("w1:p1", "w1:t1", "term-a")] })).toEqual([]);
  });

  it("stays with the tab through another pane once its own pane closed, in the same herdr", () => {
    expect(ownersLeft([owner], "life-1", { lifetime: "life-1", panes: [pane("w1:p2", "w1:t1", "term-b")] }))
      .toEqual([{ tab_id: "w1:t1", pane_id: "w1:p2", terminal_id: "term-b" }]);
  });

  it("does not take a tab of the same ID for its own where no herdr is proven", () => {
    expect(ownersLeft([owner], undefined, { panes: [pane("w1:p2", "w1:t1", "term-b")] })).toEqual([]);
    expect(ownersLeft([owner], "life-1", { panes: [pane("w1:p2", "w1:t1", "term-b")] })).toEqual([]);
  });

  it("goes with its tab", () => {
    expect(ownersLeft([owner], "life-1", { lifetime: "life-1", panes: [pane("w1:p9", "w1:t2", "term-z")] })).toEqual([]);
  });

  it("knows an owner without a terminal by its pane, then by its tab", () => {
    const bare: BrowserPanelOwner = { tab_id: "w1:t1", pane_id: "w1:p1" };
    expect(ownersLeft([bare], undefined, { panes: [pane("w1:p1", "w1:t1", "")] })).toEqual([bare]);
    expect(ownersLeft([bare], undefined, { panes: [pane("w1:p2", "w1:t1", "")] })).toEqual([{ tab_id: "w1:t1", pane_id: "w1:p2" }]);
    expect(ownersLeft([bare], undefined, { panes: [pane("w1:p1", "w1:t2", "")] })).toEqual([]);
  });

  it("counts two owners that ended in one tab once", () => {
    const second: BrowserPanelOwner = { tab_id: "w1:t2", pane_id: "w1:p2", terminal_id: "term-b" };
    const roster = { lifetime: "life-1", panes: [pane("w1:p1", "w1:t1", "term-a"), pane("w1:p2", "w1:t1", "term-b")] };
    expect(ownersLeft([owner, second], "life-1", roster)).toEqual([owner]);
  });
});

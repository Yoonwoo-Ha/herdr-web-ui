import { describe, expect, it } from "bun:test";
import { keptPage, localPageAddress, ownAddress, pageAddress, pageLabel, panelUrl, pcPage, pcPageOf, shouldOpenWebPage, shownAddress, siteOf, sitePage, wantsPanel, webPage } from "./webPanel.ts";

const lan = { protocol: "http:", hostname: "100.123.228.51", origin: "http://100.123.228.51:7317" };
const local = { protocol: "http:", hostname: "localhost", origin: "http://localhost:7317" };

describe("panelUrl", () => {
  it("names a loopback dev server under the host the browser used for the app", () => {
    expect(panelUrl("http://localhost:5173/", lan)).toBe("http://100.123.228.51:5173/");
    expect(panelUrl("http://127.0.0.1:3000/docs?x=1#top", lan)).toBe("http://100.123.228.51:3000/docs?x=1#top");
    expect(panelUrl("http://0.0.0.0:8080", lan)).toBe("http://100.123.228.51:8080/");
    expect(panelUrl("http://[::1]:4000/", lan)).toBe("http://100.123.228.51:4000/");
    expect(panelUrl("http://app.localhost:5173/", lan)).toBe("http://100.123.228.51:5173/");
    expect(panelUrl("http://localhost:5173/", local)).toBe("http://localhost:5173/");
  });

  it("frames another port of the app's own host as it is", () => {
    expect(panelUrl("http://100.123.228.51:5174/page", lan)).toBe("http://100.123.228.51:5174/page");
  });

  it("leaves every other host to a tab", () => {
    expect(panelUrl("https://github.com/ovis-sh/ovis", lan)).toBeNull();
    expect(panelUrl("http://192.168.0.10:5173/", lan)).toBeNull();
    expect(panelUrl("http://localhost.example.com:5173/", lan)).toBeNull();
  });

  it("never frames the app itself, another scheme, or a malformed address", () => {
    expect(panelUrl("http://localhost:7317/", lan)).toBeNull();
    expect(panelUrl("http://100.123.228.51:7317/settings", lan)).toBeNull();
    expect(panelUrl("javascript:alert(1)", lan)).toBeNull();
    expect(panelUrl("file:///etc/hosts", lan)).toBeNull();
    expect(panelUrl("http://", lan)).toBeNull();
  });

  it("leaves an http page to a tab when the app is https: the browser blocks it as mixed content", () => {
    const tls = { protocol: "https:", hostname: "pc.tail.ts.net", origin: "https://pc.tail.ts.net" };
    expect(panelUrl("http://localhost:5173/", tls)).toBeNull();
    expect(panelUrl("https://localhost:5173/", tls)).toBe("https://pc.tail.ts.net:5173/");
  });
});

describe("a page of another PC", () => {
  it("is kept by its PC and its address there, never in the form of an address this window frames", () => {
    const page = webPage("http://localhost:5173/app?x=1", "desk", local, true)!;
    expect(pcPageOf(page)).toEqual({ machineId: "desk", address: "http://localhost:5173/app?x=1" });
    expect(panelUrl(page, local)).toBeNull();
    expect(panelUrl(page, lan)).toBeNull();
    expect(pcPageOf(pcPage("a b:c/d", "http://127.0.0.1:3000/"))).toEqual({ machineId: "a b:c/d", address: "http://127.0.0.1:3000/" });
  });

  it("shows only where the server keeps it as that PC's panel, and only that PC's own localhost", () => {
    expect(webPage("http://localhost:5173/", "desk", local, false)).toBeNull();
    expect(webPage("http://192.168.0.10:5173/", "desk", local, true)).toBeNull();
    expect(webPage("https://github.com/ovis-sh/ovis", "desk", local, true)).toBeNull();
    expect(webPage("http://localhost:5173/", "local", lan, false)).toBe("http://100.123.228.51:5173/");
    expect(webPage("http://localhost:5173/", "local", lan, true)).toBe("http://100.123.228.51:5173/");
  });

  it("reads no key that names this PC, no PC, or no web page", () => {
    for (const page of ["http://localhost:5173/", "pc:local:http://localhost:5173/", "pc::http://localhost:5173/",
      "pc:desk:javascript:alert(1)", "pc:desk:", "pc:%E0%A4%A:http://localhost:5173/", "pc:desk:http://user:pw@localhost:5173/"]) {
      expect(pcPageOf(page)).toBeNull();
    }
  });

  it("is any page a paired PC's own Ovis keeps, a site too, while a link to a site of another PC is still no panel's", () => {
    expect(keptPage("https://example.com/a", "desk", local)).toBe(pcPage("desk", "https://example.com/a"));
    expect(pcPageOf(keptPage("https://example.com/a", "desk", local)!)).toEqual({ machineId: "desk", address: "https://example.com/a" });
    expect(keptPage("http://localhost:5173/", "desk", local)).toBe(webPage("http://localhost:5173/", "desk", local, true));
    expect(keptPage("http://localhost:5173/", "local", lan)).toBe(webPage("http://localhost:5173/", "local", lan, true));
    expect(keptPage("javascript:alert(1)", "desk", local)).toBeNull();
    expect(webPage("https://example.com/a", "desk", local, true)).toBeNull();
  });
});

describe("a site", () => {
  it("shows only where the server keeps it, on this PC, in a form no window frames, and is kept and named by its own address", () => {
    const page = webPage("https://example.com/a?b=1", "local", lan, true)!;
    expect(page).toBe("site:https://example.com/a?b=1");
    expect(panelUrl(page, lan)).toBeNull();
    expect(siteOf(page)).toBe("https://example.com/a?b=1");
    expect(pageAddress(page)).toBe("https://example.com/a?b=1");
    expect(shownAddress(pageAddress(page), "local", lan)).toBe("https://example.com/a?b=1");
    expect(webPage("https://example.com/", "local", lan, false)).toBeNull();
    expect(webPage("https://example.com/", "desk", lan, true)).toBeNull();
  });

  it("is no localhost page, no other scheme and no key of another form", () => {
    expect(sitePage("http://localhost:5173/")).toBeNull();
    expect(sitePage("javascript:alert(1)")).toBeNull();
    for (const page of ["https://example.com/", "site:http://localhost:5173/", "site:file:///etc/passwd", "pc:desk:http://localhost:5173/"]) expect(siteOf(page)).toBeNull();
  });
});

describe("ownAddress", () => {
  it("names a page of this PC as that PC does, whichever name this window reached it by", () => {
    expect(ownAddress("http://100.123.228.51:5173/app?x=1#top")).toBe("http://localhost:5173/app?x=1#top");
    expect(ownAddress("https://pc.tail.ts.net:8443/")).toBe("https://localhost:8443/");
    expect(ownAddress("http://127.0.0.1:5173/")).toBe("http://localhost:5173/");
    expect(panelUrl(ownAddress(panelUrl("http://localhost:5173/a", lan)!), local)).toBe("http://localhost:5173/a");
  });
});

describe("the address a page is kept and named by", () => {
  it("is the one its PC knows it by, for a page of this PC and of another alike", () => {
    expect(pageAddress(webPage("http://127.0.0.1:5173/app?x=1", "local", lan, false)!)).toBe("http://localhost:5173/app?x=1");
    expect(pageAddress(webPage("http://127.0.0.1:5173/app", "desk", lan, true)!)).toBe("http://127.0.0.1:5173/app");
  });

  it("is shown under the host this window frames a page of this PC at, and as its PC names it for another PC's", () => {
    expect(shownAddress("http://localhost:5173/app", "local", lan)).toBe("http://100.123.228.51:5173/app");
    expect(shownAddress("http://localhost:5173/app", "local", local)).toBe("http://localhost:5173/app");
    expect(shownAddress("http://localhost:5173/app", "desk", lan)).toBe("http://localhost:5173/app");
    // an address this window cannot frame is still named, as it was kept
    expect(shownAddress("http://localhost:7317/", "local", lan)).toBe("http://localhost:7317/");
  });

  it("is labelled without its scheme, and without the path of a page at the root", () => {
    expect(pageLabel("http://localhost:5173/")).toBe("localhost:5173");
    expect(pageLabel("https://100.123.228.51:8443/docs/a?x=1#top")).toBe("100.123.228.51:8443/docs/a?x=1");
  });
});

describe("localPageAddress", () => {
  const tls = { protocol: "https:" };

  it("reads a port on this PC's loopback, in the app's own scheme unless one is typed", () => {
    expect(localPageAddress("localhost:8448", lan)).toBe("http://localhost:8448/");
    expect(localPageAddress(" :8448 ", lan)).toBe("http://localhost:8448/");
    expect(localPageAddress("127.0.0.1:8448/#/repository?path=/src", lan)).toBe("http://127.0.0.1:8448/#/repository?path=/src");
    expect(localPageAddress("[::1]:3000/docs", lan)).toBe("http://[::1]:3000/docs");
    // an https app frames only https: a port `tailscale serve` fronts is reached there
    expect(localPageAddress("localhost:8448", tls)).toBe("https://localhost:8448/");
    expect(localPageAddress("http://localhost:8448", tls)).toBe("http://localhost:8448/");
    expect(localPageAddress("HTTPS://LOCALHOST:8448/", lan)).toBe("https://localhost:8448/");
  });

  it("reads no other host, no address without a port, and no search", () => {
    for (const query of ["8448", "localhost", "localhost:", "localhost:0", "localhost:65536", "example.com:8448", "192.168.0.10:8448",
      "localhost:8448 extra", "ftp://localhost:21", "127.999.0.1:8448", "git status", "~/src", "/tmp", ""]) {
      expect(localPageAddress(query, lan)).toBeNull();
    }
  });
});

describe("wantsPanel", () => {
  it("follows the setting, and Shift turns it around", () => {
    expect(wantsPanel("tab", false)).toBe(false);
    expect(wantsPanel("tab", true)).toBe(true);
    expect(wantsPanel("panel", false)).toBe(true);
    expect(wantsPanel("panel", true)).toBe(false);
  });
});

describe("shouldOpenWebPage", () => {
  it("lets only plain and Shift left-clicks follow the app setting", () => {
    const calls: Array<[string, boolean, string]> = [];
    const open = (uri: string, shiftKey: boolean, machineId: string) => { calls.push([uri, shiftKey, machineId]); return true; };
    const click = (values: Partial<MouseEvent> = {}) => ({ button: 0, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...values }) as MouseEvent;

    expect(shouldOpenWebPage(click(), "https://pc.tail.ts.net:9000/report", open, "local")).toBe(true);
    expect(shouldOpenWebPage(click({ shiftKey: true }), "https://pc.tail.ts.net:9000/report", open, "local")).toBe(true);
    for (const modifier of ["metaKey", "ctrlKey", "altKey"] as const) {
      expect(shouldOpenWebPage(click({ [modifier]: true }), "https://pc.tail.ts.net:9000/report", open, "local")).toBe(false);
    }
    expect(shouldOpenWebPage(click({ button: 1 }), "https://pc.tail.ts.net:9000/report", open, "local")).toBe(false);
    expect(calls).toEqual([
      ["https://pc.tail.ts.net:9000/report", false, "local"],
      ["https://pc.tail.ts.net:9000/report", true, "local"],
    ]);
  });
});

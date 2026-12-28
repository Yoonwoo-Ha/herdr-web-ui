import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { accountServiceUrl } from "../account/mailbox.ts";
import { accountServiceOrigin, accountShell, appName, CONTENT_SECURITY_POLICY, contentSecurityPolicy, manifestBody, parseFrameAncestors, renameManifest, renameShell, requestOrigin, shellContentSecurityPolicy, staticSite } from "./static.ts";

// The sources Vite builds from: apps/web/public/ is copied into dist/ as it is, and the meta survives the build.
const root = join(import.meta.dir, "../../..");
const manifest = readFileSync(join(root, "apps", "web", "public", "manifest.webmanifest"), "utf8");
const shell = readFileSync(join(root, "apps", "web", "index.html"), "utf8");

describe("OVIS_APP_NAME", () => {
  const previous = process.env["OVIS_APP_NAME"];
  afterEach(() => {
    if (previous === undefined) delete process.env["OVIS_APP_NAME"]; else process.env["OVIS_APP_NAME"] = previous;
  });

  it("is off when unset or blank", () => {
    delete process.env["OVIS_APP_NAME"];
    expect(appName()).toBeNull();
    process.env["OVIS_APP_NAME"] = "   ";
    expect(appName()).toBeNull();
    process.env["OVIS_APP_NAME"] = "  work laptop ";
    expect(appName()).toBe("work laptop");
  });

  it("renames the manifest and keeps everything else, the id included", () => {
    const renamed = JSON.parse(renameManifest(manifest, "laptop")) as Record<string, unknown>;
    const original = JSON.parse(manifest) as Record<string, unknown>;
    expect(renamed).toEqual({ ...original, name: "laptop", short_name: "laptop" });
    expect(renamed["id"]).toBe("/");
  });

  it("relates the manifest to its own absolute id and keeps everything else", () => {
    delete process.env["OVIS_APP_NAME"];
    const related = JSON.parse(manifestBody(manifest, "http://127.0.0.1:7317")) as Record<string, unknown>;
    const original = JSON.parse(manifest) as Record<string, unknown>;
    expect(related).toEqual({ ...original, related_applications: [{ platform: "webapp", id: "http://127.0.0.1:7317/" }] });
    expect(original["related_applications"]).toBeUndefined();
  });

  it("relates the manifest after the rename, and without one", () => {
    delete process.env["OVIS_APP_NAME"];
    const plain = JSON.parse(manifestBody(manifest, "https://pc.example")) as Record<string, unknown>;
    expect(plain["name"]).toBe((JSON.parse(manifest) as Record<string, unknown>)["name"]);
    expect(plain["related_applications"]).toEqual([{ platform: "webapp", id: "https://pc.example/" }]);
    process.env["OVIS_APP_NAME"] = "laptop";
    const named = JSON.parse(manifestBody(manifest, "https://pc.example")) as Record<string, unknown>;
    expect(named).toMatchObject({ name: "laptop", short_name: "laptop", id: "/" });
    expect(named["related_applications"]).toEqual([{ platform: "webapp", id: "https://pc.example/" }]);
  });

  it("takes the origin from the Host header and the proxy's scheme", () => {
    expect(requestOrigin(new Request("http://127.0.0.1:7317/manifest.webmanifest"))).toBe("http://127.0.0.1:7317");
    expect(requestOrigin(new Request("http://127.0.0.1:7317/x", { headers: { host: "pc.tailnet.ts.net", "x-forwarded-proto": "https" } })))
      .toBe("https://pc.tailnet.ts.net");
    expect(requestOrigin(new Request("http://127.0.0.1:7317/x", { headers: { "x-forwarded-proto": "wss" } }))).toBe("http://127.0.0.1:7317");
  });

  it("renames the iOS home-screen title in the shell and nothing else", () => {
    const renamed = renameShell(shell, "laptop");
    expect(renamed).toContain('<meta name="apple-mobile-web-app-title" content="laptop" />');
    expect(renamed.replace("content=\"laptop\"", "content=\"Ovis\"")).toBe(shell);
  });

  it("frames the other ports of the request's own host and no other host", () => {
    expect(contentSecurityPolicy("http://100.123.228.51:7317")).toContain("frame-src 'self' http://100.123.228.51:* https://100.123.228.51:* blob:;");
    expect(contentSecurityPolicy("https://pc.tailnet.ts.net")).toContain("frame-src 'self' http://pc.tailnet.ts.net:* https://pc.tailnet.ts.net:* blob:;");
    expect(contentSecurityPolicy("http://[::1]:7317")).toContain("frame-src 'self' http://[::1]:* https://[::1]:* blob:;");
    expect(contentSecurityPolicy("http://100.123.228.51:7317").replace(/ http:\/\/\S+ https:\/\/\S+/, "")).toBe(contentSecurityPolicy());
  });

  it("keeps frame-src to itself (and blob: while the account service is enabled) without an origin or with a host that is no host name", () => {
    expect(contentSecurityPolicy()).toContain("frame-src 'self' blob:;");
    expect(contentSecurityPolicy("not a url")).toBe(contentSecurityPolicy());
    expect(contentSecurityPolicy("http://a_b;script-src *")).toBe(contentSecurityPolicy());
    expect(CONTENT_SECURITY_POLICY).toContain("frame-src 'self';");
  });

  it("fetches the manifest with the page's cookies, so a sign-in proxy lets it through", () => {
    expect(shell).toMatch(/<link rel="manifest" href="[^"]+" crossorigin="use-credentials" \/>/);
  });

  it("escapes the name in the shell", () => {
    const renamed = renameShell(shell, `a"b<c>&$1 $&`);
    expect(renamed).toContain('content="a&quot;b&lt;c&gt;&amp;$1 $&amp;"');
    expect(renameShell(shell, "O's")).toContain('content="O&#x27;s"');
  });
});

describe("the hosted shell's policy", () => {
  const directives = (policy: string) => new Map(policy.split("; ").map((directive) => [directive.slice(0, directive.indexOf(" ")), directive]));

  it("differs from the app's only in connect-src, media-src and frame-src", () => {
    const app = directives(CONTENT_SECURITY_POLICY);
    const hosted = directives(shellContentSecurityPolicy());
    expect([...hosted.keys()]).toEqual([...app.keys()]);
    const changed = [...app.keys()].filter((name) => app.get(name) !== hosted.get(name));
    expect(changed).toEqual(["connect-src", "media-src", "frame-src"]);
    expect(hosted.get("connect-src")).toBe("connect-src 'self' wss: https://account.ovis.sh");
    expect(hosted.get("media-src")).toBe("media-src 'self' blob:");
    expect(hosted.get("frame-src")).toBe("frame-src 'self' blob:");
  });

  it("keeps the inline styles xterm and the measured layouts need, and the bundled data: fonts", () => {
    const hosted = directives(shellContentSecurityPolicy());
    expect(hosted.get("style-src")).toBe("style-src 'self' 'unsafe-inline'");
    expect(hosted.get("font-src")).toBe("font-src 'self' data:");
    expect(hosted.get("script-src")).toBe("script-src 'self' 'wasm-unsafe-eval'");
  });
});

describe("the PC's own pages and the account service", () => {
  const connect = () => contentSecurityPolicy().split("; ").find((directive) => directive.startsWith("connect-src "));
  const frame = () => contentSecurityPolicy().split("; ").find((directive) => directive.startsWith("frame-src "));
  const saved = process.env["OVIS_ACCOUNT_SERVICE_URL"];
  const restore = () => { if (saved === undefined) delete process.env["OVIS_ACCOUNT_SERVICE_URL"]; else process.env["OVIS_ACCOUNT_SERVICE_URL"] = saved; };

  it("allows browser relay origins even when the account service is off, and allows the account origin only when enabled", () => {
    const prior = process.env["OVIS_RELAY_URL"];
    try {
      delete process.env["OVIS_ACCOUNT_SERVICE_URL"];
      delete process.env["OVIS_RELAY_URL"];
      expect(connect()).toBe("connect-src 'self' https://account.ovis.sh wss://relay.ovis.sh wss://relay-ap.ovis.sh");
      expect(frame()).toBe("frame-src 'self' blob:");
      process.env["OVIS_RELAY_URL"] = "wss://relay.example.com:8443";
      expect(connect()).toEndWith(" wss://relay.example.com:8443");
      process.env["OVIS_RELAY_URL"] = "wss://*.example.com";
      process.env["OVIS_ACCOUNT_SERVICE_URL"] = "https://account.example.com/some/path";
      expect(connect()).toBe("connect-src 'self' https://account.example.com wss://relay.ovis.sh wss://relay-ap.ovis.sh");
      expect(frame()).toBe("frame-src 'self' blob:");
      process.env["OVIS_ACCOUNT_SERVICE_URL"] = "off";
      expect(connect()).toBe("connect-src 'self' wss://relay.ovis.sh wss://relay-ap.ovis.sh");
      expect(frame()).toBe("frame-src 'self'");
      process.env["OVIS_RELAY_URL"] = "wss://relay.example.com:8443";
      expect(connect()).toBe("connect-src 'self' wss://relay.ovis.sh wss://relay-ap.ovis.sh wss://relay.example.com:8443");
      delete process.env["OVIS_RELAY_URL"];
      process.env["OVIS_ACCOUNT_SERVICE_URL"] = "http://127.0.0.1:8787";
      expect(connect()).toBe("connect-src 'self' wss://relay.ovis.sh wss://relay-ap.ovis.sh");
      expect(frame()).toBe("frame-src 'self'");
      expect(accountServiceOrigin("https://bad host")).toBeNull();
    } finally {
      restore();
      if (prior === undefined) delete process.env["OVIS_RELAY_URL"]; else process.env["OVIS_RELAY_URL"] = prior;
    }
  });

  it("names the same service in the shell's own meta as its policy admits, and none when it is off or not https", () => {
    const meta = (html: string) => /<meta name="ovis-pc-account-service" content="([^"]*)" \/>\n<\/head>/.exec(html)?.[1] ?? null;
    try {
      delete process.env["OVIS_ACCOUNT_SERVICE_URL"];
      expect(meta(accountShell(shell))).toBe("https://account.ovis.sh");
      process.env["OVIS_ACCOUNT_SERVICE_URL"] = "https://account.example.com/some/path";
      expect(meta(accountShell(shell))).toBe("https://account.example.com");
      for (const value of ["off", "http://127.0.0.1:8787"]) {
        process.env["OVIS_ACCOUNT_SERVICE_URL"] = value;
        expect(accountShell(shell)).toBe(shell);
      }
    } finally { restore(); }
  });

  it("collects the mailbox from account.ovis.sh by default, and from none when the service is off", () => {
    try {
      delete process.env["OVIS_ACCOUNT_SERVICE_URL"];
      expect(accountServiceUrl()).toBe("https://account.ovis.sh");
      expect(accountServiceUrl("http://127.0.0.1:8787/v1")).toBe("http://127.0.0.1:8787");
      process.env["OVIS_ACCOUNT_SERVICE_URL"] = "off";
      expect(() => accountServiceUrl()).toThrow("turned off");
      expect(() => accountServiceUrl(" OFF ")).toThrow("turned off");
    } finally { restore(); }
  });
});

describe("OVIS_FRAME_ANCESTORS", () => {
  const frameAncestors = (origin?: string, options?: { allowFrameAncestors?: boolean }) =>
    contentSecurityPolicy(origin, options).split("; ").find((directive) => directive.startsWith("frame-ancestors "));
  const saved = process.env["OVIS_FRAME_ANCESTORS"];
  afterEach(() => {
    if (saved === undefined) delete process.env["OVIS_FRAME_ANCESTORS"];
    else process.env["OVIS_FRAME_ANCESTORS"] = saved;
  });

  it("keeps frame-ancestors 'none' when unset or blank", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      delete process.env["OVIS_FRAME_ANCESTORS"];
      expect(frameAncestors()).toBe("frame-ancestors 'none'");
      process.env["OVIS_FRAME_ANCESTORS"] = "   \t ";
      expect(frameAncestors()).toBe("frame-ancestors 'none'");
      expect(warn).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });

  it("allows listed https origins (hostnames, IPv4/IPv6 with ports) alongside 'self', normalized and deduplicated", () => {
    process.env["OVIS_FRAME_ANCESTORS"] = "https://dashboard.example.ts.net https://192.168.1.10:8443 https://[::1]:8443 https://DASHBOARD.example.ts.net:443";
    expect(frameAncestors()).toBe("frame-ancestors 'self' https://dashboard.example.ts.net https://192.168.1.10:8443 https://[::1]:8443");
    // the hosted shell's static policy is unaffected by a PC's env var
    expect(shellContentSecurityPolicy()).toContain("frame-ancestors 'none'");
  });

  it("rejects invalid values and fails closed to 'none', warning once per invalid value", () => {
    const invalid = [
      "*",
      "https://*.example.ts.net",
      "http://dashboard.example.ts.net",
      "'self'",
      "'none'",
      "https://dashboard.example.ts.net/app",
      "https://dashboard.example.ts.net/",
      "https://dashboard.example.ts.net?a=1",
      "https://dashboard.example.ts.net?",
      "https://dashboard.example.ts.net#hash",
      "https://user:pass@dashboard.example.ts.net",
      "https://@dashboard.example.ts.net",
      "https://dashboard.example.ts.net:0",
      "https://dashboard.example.ts.net:",
      "https://dashboard.example.ts.net; script-src 'unsafe-inline'",
      "https://good.example.ts.net http://bad.example.ts.net",
      Array.from({ length: 33 }, (_, i) => `https://h${i}.example.ts.net`).join(" "),
    ];
    for (const value of invalid) {
      expect(parseFrameAncestors(value)).toEqual({ origins: [], invalid: true });
    }
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      process.env["OVIS_FRAME_ANCESTORS"] = "https://good.ts.net http://bad.ts.net";
      expect(frameAncestors()).toBe("frame-ancestors 'none'");
      expect(frameAncestors("https://pc.ts.net")).toBe("frame-ancestors 'none'");
      expect(warn).toHaveBeenCalledTimes(1);
    } finally { warn.mockRestore(); }
  });

  it("keeps /callback out of OVIS_FRAME_ANCESTORS", () => {
    process.env["OVIS_FRAME_ANCESTORS"] = "https://dashboard.example.ts.net";
    expect(frameAncestors(undefined, { allowFrameAncestors: false })).toBe("frame-ancestors 'none'");
  });
});

it("serves a build named by a relative path from where the server started", () => withTempDir("ovis-static-site-", async (parent) => {
  mkdirSync(join(parent, "fixture-dist"));
  writeFileSync(join(parent, "fixture-dist", "index.html"), "<html>fixture shell</html>");
  writeFileSync(join(parent, "fixture-dist", "sw.js"), "// fixture worker\n");
  const started = process.cwd();
  process.chdir(parent);
  let site: ReturnType<typeof staticSite>;
  try { site = staticSite("./fixture-dist"); } finally { process.chdir(started); }
  expect(await (await site("/sw.js")).text()).toBe("// fixture worker\n");
}));

it("serves static assets with expected Content-Type headers", () => withTempDir("ovis-static-mime-", async (dir) => {
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<html></html>");
  writeFileSync(join(dir, "sw.js"), "// sw\n");
  writeFileSync(join(dir, "assets", "a.css"), "body{}");
  writeFileSync(join(dir, "data.json"), "{}");
  writeFileSync(join(dir, "notes.md"), "# hi");
  writeFileSync(join(dir, "manifest.webmanifest"), '{"name":"Ovis"}');
  writeFileSync(join(dir, "icon.svg"), "<svg/>");
  writeFileSync(join(dir, "assets", "mod.wasm"), "");
  writeFileSync(join(dir, "raw"), "bytes");
  const site = staticSite(dir);
  expect((await site("/sw.js")).headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect((await site("/assets/a.css")).headers.get("content-type")).toBe("text/css; charset=utf-8");
  expect((await site("/data.json")).headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect((await site("/notes.md")).headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect((await site("/manifest.webmanifest")).headers.get("content-type")).toBe("application/manifest+json; charset=utf-8");
  expect((await site("/icon.svg")).headers.get("content-type")).toBe("image/svg+xml");
  expect((await site("/assets/mod.wasm")).headers.get("content-type")).toBe("application/wasm");
  expect((await site("/raw")).headers.get("content-type")).toBe("application/octet-stream");
}));

it("serves the new client's page for every path under /next, and no page for a file that is gone", () => withTempDir("next-client-", async (dir) => {
  mkdirSync(join(dir, "next", "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "old");
  const site = staticSite(dir);
  const text = async (path: string) => (await site(path)).text();
  // a build of the old client alone
  expect(await text("/next/")).toBe("old");
  writeFileSync(join(dir, "next", "index.html"), "new");
  writeFileSync(join(dir, "next", "assets", "a.js"), "code");
  expect(await Promise.all(["/next", "/next/", "/next/pane/p", "/next/assets/a.js", "/nextcloud", "/"].map(text))).toEqual(["new", "new", "new", "code", "new", "new"]);
  expect([(await site("/next/pane/p")).headers.get("cache-control"), (await site("/next/assets/b.js")).status]).toEqual(["no-cache", 404]);
  const before = process.env["OVIS_APP_NAME"];
  try {
    process.env["OVIS_APP_NAME"] = "laptop";
    writeFileSync(join(dir, "next", "index.html"), '<meta name="apple-mobile-web-app-title" content="Ovis" />');
    expect(await text("/next/")).toBe('<meta name="apple-mobile-web-app-title" content="laptop" />');
  } finally { if (before === undefined) delete process.env["OVIS_APP_NAME"]; else process.env["OVIS_APP_NAME"] = before; }
}));

it("tells the new screens where the account service is, as the earlier page", () => withTempDir("new-account-", async (dir) => {
  const site = staticSite(dir), page = "<head><title>Ovis</title></head>";
  mkdirSync(join(dir, "next"));
  for (const file of ["index.html", "next/index.html"]) writeFileSync(join(dir, file), page);
  for (const path of ["/", "/settings/devices", "/callback"]) expect(await (await site(path)).text()).toContain('<meta name="ovis-pc-account-service"');
}));

it("gives a worker of 0.5.19 a page it does not keep in the place of its own", () => withTempDir("not-kept-", async (dir) => {
  const site = staticSite(dir);
  mkdirSync(join(dir, "next"));
  for (const [file, name] of [["index.html", "earlier"], ["next/index.html", "new"]] as const) writeFileSync(join(dir, file), `<head></head><body>${name}</body>`);
  // it looks for the files of a page this way, and keeps none of which one is not to be had (v0.5.19:apps/web/public/sw.js shellFiles, keepShell)
  const files = async (path: string, search = ""): Promise<string[]> => [...(await (await site(path, null, undefined, search)).text()).matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)="(\/assets\/[^"?#]+\.(?:js|css))"/g)].map(([, file]) => file!);
  const [named] = await files("/pane/p");
  expect((await site(named!)).status).toBe(404);
  expect(await files("/", "?today=1")).toEqual([]);
}));

it("opens the new screens at the root and wherever they stand, and the earlier page for what only that has", () => withTempDir("new-first-", async (dir) => {
  const page = (name: string): string => `<head><title>${name}</title><script src=first.js></script></head>`, site = staticSite(dir), before = process.env["OVIS_NEW_FIRST"];
  const shown = async (...addresses: string[]): Promise<string[]> => Promise.all(addresses.map(async (address) => {
    const { pathname, search } = new URL(address, "http://pc"), html = await (await site(pathname, null, undefined, search)).text();
    return `${/<title>(\w+)/.exec(html)![1]}${/<\/title>\s*<meta name="ovis-new-first"[^>]*><script/.test(html) ? " first" : ""}`;
  }));
  const screens = ["/", "/index.html", "/pane/p", "/pc/b/pane/p", "/settings/devices", "/next/pane/p", "/next/index.html", "/?pane=p", "/callback?code=1"], kept = ["/?settings=agents&today=1"];
  writeFileSync(join(dir, "index.html"), page("earlier"));
  try {
    delete process.env["OVIS_NEW_FIRST"];
    expect(await shown("/", "/pane/p")).toEqual(["earlier", "earlier"]);
    mkdirSync(join(dir, "next"));
    writeFileSync(join(dir, "next", "index.html"), page("new"));
    expect(await shown(...screens)).toEqual(screens.map(() => "new first"));
    expect(await shown(...kept)).toEqual(["earlier first"]);
    const returned = await site("/callback", null, "http://pc", "?code=1");
    expect([returned.headers.get("cache-control"), returned.headers.get("content-security-policy")]).toEqual(["no-store", expect.stringContaining("frame-ancestors 'none'")]);
    process.env["OVIS_NEW_FIRST"] = "0";
    expect(await shown("/", "/?pane=p", "/next/", "/pane/p")).toEqual(["earlier", "earlier", "new", "new"]);
  } finally { if (before === undefined) delete process.env["OVIS_NEW_FIRST"]; else process.env["OVIS_NEW_FIRST"] = before; }
}));

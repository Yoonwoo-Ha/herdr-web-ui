import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONTENT_SECURITY_POLICY, IMMUTABLE_CACHE, REVALIDATE, shellContentSecurityPolicy } from "../apps/host/routes/static.ts";
import { RENDER_PATH } from "../packages/protocol/render-host.ts";
import { nextIndexHtml } from "./next-shell-build.ts";
import { ANDROID_APP_FINGERPRINTS, APP_ID, IOS_APP_ID, MISSING_ASSET_PAGE, RENDER_DOCUMENT, SHELL_FILE_NAMES, SHELL_META, shellBuild, shellFiles, shellHeaders, shellManifest, shellPolicies, shellRedirects } from "./shell-build.ts";

const root = join(import.meta.dir, "..");
/** The first page, and that of a PC. */
const PAGES = ["first.html", "index.html"].map((page) => readFileSync(join(root, "apps/web/client", page), "utf8"));
const manifest = readFileSync(join(root, "apps", "web", "public", "manifest.webmanifest"), "utf8");

function headerBlocks(text: string): Map<string, string[]> {
  const blocks = new Map<string, string[]>();
  let path: string | null = null;
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.startsWith("#")) { path = null; continue; }
    if (!line.startsWith(" ")) { path = line; blocks.set(path, []); continue; }
    if (path === null) throw new Error(`header line outside a block: ${line}`);
    blocks.get(path)!.push(line.trim());
  }
  return blocks;
}

describe("the shell's page", () => {
  /** `at`: today's screens have the first in that document, the new ones the second. */
  const renderHost = (at = 0) => {
    const html = shellFiles(manifest)["render.html"] ?? "";
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][at]?.[1];
    expect(script).toBeDefined();
    const listeners = new Set<(event: unknown) => void>();
    const parent = { postMessage() {} };
    const calls: string[] = [], frames: Array<{ sandbox: string | null; srcdoc: string }> = [];
    const document = {
      open: () => calls.push("open"), write: (html: string) => calls.push(html), close: () => calls.push("close"),
      head: { append: (meta: { httpEquiv: string; content: string }) => calls.push(`${meta.httpEquiv}: ${meta.content}`) },
      createElement: (tag: string) => { const attrs = new Map<string, string>(); return { tag, srcdoc: "", style: { cssText: "" }, setAttribute: (name: string, value: string) => { attrs.set(name, value); }, attrs }; },
      body: { replaceChildren: (node: { tag: string; srcdoc: string; attrs: Map<string, string> }) => { calls.push(`frame:${node.tag}`); frames.push({ sandbox: node.attrs.get("sandbox") ?? null, srcdoc: node.srcdoc }); } },
    };
    new Function("parent", "document", "addEventListener", "removeEventListener", script ?? "")(parent, document,
      (_type: string, listener: (event: unknown) => void) => listeners.add(listener),
      (_type: string, listener: (event: unknown) => void) => listeners.delete(listener));
    const fire = (source: unknown, data: unknown) => { for (const listener of listeners) listener({ source, data, ports: [] }); };
    return { parent, calls, frames, listeners, fire };
  };

  it("renders exactly one parent message through document.open/write/close, when the person asked for the page's scripts", () => {
    const { parent, calls, frames, listeners, fire } = renderHost();
    fire({}, { type: "ovis-render", html: "foreign", scripts: true });
    fire(parent, { type: "ovis-render", html: 1, scripts: true });
    expect(calls).toEqual([]);
    fire(parent, { type: "ovis-render", html: "<body>owned</body>", scripts: true });
    fire(parent, { type: "ovis-render", html: "second", scripts: true });
    expect(calls).toEqual(["open", "<body>owned</body>", "close"]);
    expect(frames).toEqual([]);
    expect(listeners.size).toBe(0);
  });

  it("draws a page whose scripts were not asked for in a frame of its own that runs none, and never writes it into its own document", () => {
    // anything but `scripts: true` is a page without its scripts: a message that says nothing about them too
    for (const scripts of [false, undefined, "true", 1]) {
      const { parent, calls, frames, listeners, fire } = renderHost();
      fire({}, { type: "ovis-render", html: "foreign", scripts });
      expect(calls).toEqual([]);
      fire(parent, { type: "ovis-render", html: "<body><script>run()</script>owned</body>", ...(scripts === undefined ? {} : { scripts }) });
      fire(parent, { type: "ovis-render", html: "second", scripts: true });
      expect(calls).toEqual(["frame:iframe"]);
      expect(frames).toEqual([{ sandbox: "", srcdoc: "<body><script>run()</script>owned</body>" }]);
      expect(listeners.size).toBe(0);
    }
  });

  it("draws a page of the new screens in a frame of its own under a policy said there too, with a guard before the scripts the person asked for", () => {
    const draw = (scripts?: boolean) => {
      const { parent, calls, frames, fire } = renderHost(1);
      fire({}, { type: "ovis-page", html: "foreign", scripts: true });
      fire(parent, { type: "ovis-render", html: "of today's screens", scripts: true });
      expect(calls).toEqual([]);
      fire(parent, { type: "ovis-page", html: "<body>owned</body>", scripts });
      fire(parent, { type: "ovis-page", html: "second", scripts: true });
      expect(calls).toEqual([expect.stringMatching(/^Content-Security-Policy: default-src 'none'; /), "frame:iframe"]);
      return frames[0]!;
    };
    expect([draw(), draw(false)]).toEqual(Array(2).fill({ sandbox: "", srcdoc: '<!doctype html><base href="about:srcdoc"><body>owned</body>' }));
    const words = [draw(true), draw(true)].map(({ sandbox, srcdoc }) => {
      expect(sandbox).toBe("allow-scripts");
      return /^<!doctype html><base [^>]*><meta http-equiv="Content-Security-Policy" content="script-src 'nonce-(\d{20,})' 'unsafe-eval'"><script nonce="(\d+)">[^]*?<\/script><body>owned<\/body>$/.exec(srcdoc)!.slice(1);
    });
    // a word for this one page, by which nothing else begins
    expect(words.map(([named, given]) => named === given)).toEqual([true, true]);
    expect(words[0]![0]).not.toBe(words[1]![0]);
  });

  it.each(PAGES)("carries the shell meta at its head, which the page of a PC's own server does not", (page) => {
    const html = nextIndexHtml(page);
    expect(page).not.toContain('name="ovis-shell"');
    expect(html.indexOf(SHELL_META)).toBeGreaterThan(html.indexOf("<head>"));
    // whatever runs in the head reads the mode where it stands
    expect(html.indexOf(SHELL_META)).toBeLessThan(html.search(/<script|<link|<style/));
  });

  it("says in the first page alone that the page of a PC comes too, by which the worker keeps the build before until both are here", () => {
    expect(PAGES.map((page) => nextIndexHtml(page).includes('<meta name="ovis-next" content="1" />'))).toEqual([true, false]);
  });

  it("links one manifest, relative to the page, so a PC's scope installs its own", () => {
    expect(PAGES.map((page) => [...nextIndexHtml(page).matchAll(/<link rel="manifest" href="([^"]*)" crossorigin="use-credentials" \/>/g)].map(([, href]) => href))).toEqual([["manifest.webmanifest?v=2"], ["../manifest.webmanifest?v=2"]]);
  });

  it("names account.ovis.sh unless the build names another https service or none", () => {
    const page = PAGES[0]!;
    expect(nextIndexHtml(page)).toContain('<meta name="ovis-account-service" content="https://account.ovis.sh" />');
    for (const off of ["off", "", "http://account.example"]) expect(nextIndexHtml(page, { OVIS_ACCOUNT_SERVICE_URL: off })).not.toContain("ovis-account");
    const github = nextIndexHtml(page, { OVIS_ACCOUNT_SERVICE_URL: "https://account.example/v1/" });
    expect(github).toContain('<meta name="ovis-account-service" content="https://account.example" />');
    expect(github).not.toContain("ovis-account-providers");
    const both = nextIndexHtml(page, { OVIS_ACCOUNT_SERVICE_URL: "https://account.example", OVIS_ACCOUNT_PROVIDERS: "github, apple, \"><script>" });
    expect(both).toContain('<meta name="ovis-account-providers" content="github,apple" />');
    expect(both.indexOf("ovis-account-providers")).toBeLessThan(both.indexOf("</head>"));
  });
});

describe("the shell's app links", () => {
  const files = shellFiles(manifest);

  it("let the Android app open a PC's pages, signed with Play's key or the upload key", () => {
    expect(JSON.parse(files[".well-known/assetlinks.json"] ?? "null")).toEqual([{
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: APP_ID, sha256_cert_fingerprints: ANDROID_APP_FINGERPRINTS },
    }]);
    expect(APP_ID).toBe(JSON.parse(readFileSync(join(root, "apps", "mobile", "capacitor.config.json"), "utf8")).appId);
    for (const fingerprint of ANDROID_APP_FINGERPRINTS) expect(fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });

  it("name the same app and only a PC's pages for iOS", () => {
    expect(JSON.parse(files[".well-known/apple-app-site-association"] ?? "null")).toEqual({
      applinks: { details: [{ appIDs: [IOS_APP_ID], components: [{ "/": "/s/*" }] }] },
    });
    expect(IOS_APP_ID).toBe(`5987KT43TJ.${APP_ID}`);
  });

  it("are sent as JSON, which iOS asks of a file with no extension", () => {
    expect(headerBlocks(shellHeaders()).get("/.well-known/*")).toEqual(["Content-Type: application/json"]);
  });

  it("match the Android app's verified link", () => {
    const androidManifest = readFileSync(join(root, "apps", "mobile", "android", "app", "src", "main", "AndroidManifest.xml"), "utf8");
    expect(androidManifest).toMatch(/<intent-filter android:autoVerify="true">[^]*?<data android:scheme="https" android:host="app\.ovis\.sh" android:pathPrefix="\/s\/" \/>[^]*?<\/intent-filter>/);
  });
});

describe("the shell's manifest", () => {
  it("is the app's with a relative id, start and scope", () => {
    const original = JSON.parse(manifest) as Record<string, unknown>;
    const hosted = JSON.parse(shellManifest(manifest)) as Record<string, unknown>;
    expect(hosted).toEqual({ ...original, id: "./", start_url: "./", scope: "./" });
    expect(new URL(hosted["scope"] as string, "https://app.example/s/0123/manifest.webmanifest").pathname).toBe("/s/0123/");
    expect(new URL(hosted["id"] as string, "https://app.example/manifest.webmanifest").pathname).toBe("/");
  });
});

describe("the shell's redirects", () => {
  it("rewrite a PC's scope to the shell, its manifest and its worker, the files before the catch-all", () => {
    const rules = shellRedirects().split("\n").filter((line) => line !== "" && !line.startsWith("#")).map((line) => line.split(" "));
    expect(rules).toEqual([
      ["/s/:id", "/s/:id/", "301"],
      ["/s/:id/manifest.webmanifest", "/manifest.webmanifest", "200"],
      ["/s/:id/sw.js", "/sw.js", "200"],
      [RENDER_PATH, RENDER_DOCUMENT, "200"],
      ["/s/:id/next", "/s/:id/next/", "301"],
      ["/s/:id/next/", "/next", "200"],
      ["/s/*", "/index.html", "200"],
    ]);
  });

  it("have a PC's page asked for anew each time", () => {
    expect(headerBlocks(shellHeaders()).get("/next")).toEqual([`Cache-Control: ${REVALIDATE}`]);
  });

  it("give a PC that still runs 0.5.19 the shell of that release only in a build that carries it", () => {
    expect(shellRedirects() + shellHeaders()).not.toContain("before");
    const rules = shellRedirects(true).split("\n");
    expect(rules.indexOf("/s/:id/before/ /before 200")).toBeGreaterThan(-1);
    expect(rules.indexOf("/s/:id/before/ /before 200")).toBeLessThan(rules.indexOf("/s/* /index.html 200"));
    // its render host stands beside its own page, with the policy of that one alone
    expect(rules).toContain(`/s/:id/before/~render ${RENDER_DOCUMENT} 200`);
    expect(headerBlocks(shellHeaders(true)).get("/s/:id/before/~render")).toEqual(headerBlocks(shellHeaders()).get(RENDER_PATH));
    expect(headerBlocks(shellHeaders(true)).get("/before")).toEqual([`Cache-Control: ${REVALIDATE}`]);
  });
});

describe("the shell's headers", () => {
  const blocks = headerBlocks(shellHeaders());

  it("send the policy derived from the app's on every path", () => {
    expect(blocks.get("/*")).toEqual([`Content-Security-Policy: ${shellContentSecurityPolicy()}`]);
    expect(shellContentSecurityPolicy()).not.toBe(CONTENT_SECURITY_POLICY);
  });

  it("give the render host the page policy alone, detaching the shell's first, and render.html at its own address too", () => {
    const { render } = shellPolicies(), sent = ["! Content-Security-Policy", `Content-Security-Policy: ${render}`, "Connection-Allowlist: (response-origin)"];
    expect(blocks.get(RENDER_PATH)).toEqual(sent);
    expect(blocks.get(RENDER_DOCUMENT)).toEqual(sent);
    expect(render).not.toMatch(/'nonce-|'sha(?:256|384|512)-|https?:/);
    expect(render).toStartWith("sandbox allow-scripts; default-src 'none'; ");
    // the new screens' page has this address, and a link to a heading leads into it by that
    expect(render).toContain("; base-uri about:; ");
  });

  it("cache hashed assets for good and revalidate the shell, the worker and the manifest, under a scope too", () => {
    expect(blocks.get("/assets/*")).toEqual([`Cache-Control: ${IMMUTABLE_CACHE}`]);
    for (const path of ["/", "/index.html", "/sw.js", "/manifest.webmanifest", "/s/*"]) expect(blocks.get(path)).toEqual([`Cache-Control: ${REVALIDATE}`]);
  });

  it("keep every line under Pages' limit", () => {
    for (const line of shellHeaders().split("\n")) expect(line.length).toBeLessThanOrEqual(2000);
  });
});

describe("the shell's hashed files", () => {
  it("have a 404 page under /assets/, so Pages never answers a missing one with the page", () => {
    expect(MISSING_ASSET_PAGE.startsWith("assets/")).toBe(true);
    expect(shellFiles(manifest)[MISSING_ASSET_PAGE]).toBeString();
  });

  it("take names no 0.5.8 shell served (eight hash characters), for the app's code and its workers alike", () => {
    const config = (shellBuild().config as () => { build: { rollupOptions: { output: unknown } }; worker: { rollupOptions: { output: unknown } } })();
    expect(config.build.rollupOptions.output).toBe(SHELL_FILE_NAMES);
    expect(config.worker.rollupOptions.output).toBe(SHELL_FILE_NAMES);
    for (const name of Object.values(SHELL_FILE_NAMES)) expect(name).toMatch(/^assets\/\[name\]-\[hash:10\]/);
  });
});

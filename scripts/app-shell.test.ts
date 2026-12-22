import { describe, expect, it } from "bun:test";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { publicHttp as webPublicHttp, signInCode as webSignInCode } from "../packages/protocol/pc-address.ts";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packShell, SHELL_ASSETS } from "../apps/mobile/scripts/bundled-shell.ts";
import { appHome, appOrigin, writeNativeOrigin } from "../apps/mobile/scripts/hosted-origin.ts";
import { writePages } from "../apps/mobile/scripts/pages.ts";
import { pretendardCss } from "../apps/mobile/scripts/pretendard.ts";
// @ts-expect-error apps/mobile/web is plain JavaScript the app carries as is, without types
import { APP_HOME, APP_ORIGIN, homeHost, knownLogins, listedProviders, loopbackHost, openFailure, parseAddress, publicHttp, relayLink, signInCode, sshDetails, sshOrAddress, savedPcLabel, tabPcs, tailnetHost } from "../apps/mobile/web/shell.js";
import { phoneSavedPcs } from "../apps/web/src/components/ConnectStart.tsx";
import { addressOf, openFailureText, sshTarget } from "../apps/web/src/components/RelayAddPc.tsx";
import type { Translate } from "../apps/web/src/lib/i18n.ts";
import { isLoopbackHost, tailnetHost as webTailnetHost } from "../apps/web/src/lib/phone.ts";
import { exportPublicKey, generateKeyPair } from "../packages/mux/relay-e2ee.ts";
import { SHELL_META, shellHeaders, shellPolicies } from "./shell-build.ts";
import { encodeOffer } from "../packages/mux/relay-offer.ts";

const SERVER_ID = "0123456789abcdef0123456789abcdef";
const offer = { v: 1 as const, server_id: SERVER_ID, server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.ovis.sh", code: "123456", name: "Studio PC" };
const link = (text: string, appOrigin?: string) => relayLink(parseAddress(text), appOrigin);

describe("the sign-in buttons", () => {
  it("draws the sign-ins the account service names, in the app's order, and none it does not know", () => {
    expect(listedProviders({ providers: ["apple", "github"], device: ["github"] })).toEqual(["github", "apple"]);
    expect(listedProviders({ providers: ["google", "gitlab"], device: [] })).toEqual(["google"]);
    expect(listedProviders({ providers: [], device: [] })).toEqual([]);
  });

  it("reads nothing from an answer with no list, so the build's buttons stay", () => {
    for (const body of [null, "github", {}, { providers: "github" }, { providers: ["google"] }]) expect(listedProviders(body)).toBeNull();
  });
});

/** one of index.html's two layouts (connect.js takes the one the build's first screen asks for): its template's markup */
function layout(name: "tabs" | "column"): string {
  const html = readFileSync(join(import.meta.dir, "../apps/mobile/web/index.html"), "utf8");
  const start = html.indexOf(`<template id="${name}">`);
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</template>", start));
}

describe("the connect tabs (a bundled-home build)", () => {
  const page = layout("tabs");
  /** a tab's panel in the markup: from its own id to the next panel, or to what an open says under every tab */
  const panel = (name: string) => {
    const start = page.indexOf(`id="panel-${name}"`);
    const ends = [page.indexOf('id="panel-', start + 1), page.indexOf('<div id="feedback">', start)].filter((end) => end > start);
    return page.slice(start, Math.min(...ends));
  };

  it("are the Ovis relay, Tailscale and SSH, with no Direct tab", () => {
    expect([...page.matchAll(/role="tab" id="tab-(\w+)" data-tab="(\w+)"/g)].map(([, id, tab]) => [id, tab])).toEqual([["relay", "relay"], ["tailscale", "tailscale"], ["ssh", "ssh"]]);
    expect(page).not.toContain("panel-direct");
  });

  it("keep a scan of the PC's QR on the relay tab, outside what Tailscale turned off hides", () => {
    const relay = panel("relay");
    expect(relay).toMatch(/<button type="button" class="way" data-scan>[\s\S]*?data-ko="PC 화면의 QR 찍기">Scan the QR on the PC's screen</);
    // only #tailscale-on goes hidden with Tailscale off (connect.js checkTailscale): a scan stays outside it
    const tailscaleOn = page.slice(page.indexOf('<div id="tailscale-on">'), page.indexOf('id="panel-ssh"'));
    const scans = [...page.matchAll(/data-scan>/g)].map((match) => match.index!);
    expect(scans.some((at) => at < page.indexOf('<div id="tailscale-on">') || at > page.indexOf('<div id="tailscale-on">') + tailscaleOn.length)).toBe(true);
  });

  it("put on SSH user@host first, Add by address as a text link to an https address's field, then the PCs this phone is on", () => {
    const ssh = panel("ssh");
    const at = (needle: string) => ssh.indexOf(needle);
    // the PCs an SSH PC knows are suggestions to add, so with the controls, before the PCs this phone is on
    const order = ['id="address"', 'id="by-address"', 'id="web-address"', 'id="known-pcs"', 'id="ssh-pcs"'];
    for (const needle of order) expect(at(needle)).toBeGreaterThan(-1);
    expect(order.map(at)).toEqual([...order.map(at)].sort((a: number, b: number) => a - b));
    expect(ssh).toMatch(/<button type="button" class="text-link" id="by-address"[^>]*data-ko="주소로 추가">Add by address</);
    expect(ssh).toMatch(/<form id="address-connect"[^>]*hidden>/);
  });

  it("ends each tab in exactly one list of the PCs this phone is on, under the tab's controls", () => {
    const heading = 'data-ko="이 폰이 연결한 PC">PCs this phone is on</h2>';
    for (const [tab, list, last] of [["relay", 'id="relay-pcs"', "data-scan"], ["tailscale", 'id="tailnet"', "data-scan"], ["ssh", 'id="ssh-pcs"', 'id="web-address"']] as const) {
      const shown = panel(tab);
      expect(shown.split(heading).length - 1).toBe(1);
      expect(shown.indexOf(list)).toBeGreaterThan(shown.lastIndexOf(last));
      // the last list of the tab
      expect(shown.lastIndexOf('class="pc-list"')).toBe(shown.indexOf(`${list} class="pc-list"`) + list.length + 1);
    }
  });

  it("keep the relay tab's sign-in buttons", () => {
    expect([...panel("relay").matchAll(/data-provider="(\w+)"/g)].map(([, provider]) => provider)).toEqual(["github", "google", "apple"]);
  });
});

describe("the one column (a hosted-home build, where the hosted screen did not load)", () => {
  const page = layout("column");
  const at = (needle: string) => page.indexOf(needle);

  it("has no tabs, no sign-in and no relay tab: those need the internet and the hosted page", () => {
    for (const needle of ['role="tab"', "data-provider", "panel-relay", "Ovis relay", "Ovis 릴레이"]) expect([needle, page.includes(needle)]).toEqual([needle, false]);
  });

  it("puts the line and Try again first, then the address field, QR, SSH, the PCs an SSH PC knows and every PC this phone saved", () => {
    const order = ['id="offline"', 'id="try-home"', 'id="direct-label"', 'id="web-address"', "data-scan", 'id="ssh-way"', 'id="address"', 'id="known-pcs"', 'id="pcs"'];
    for (const needle of order) expect([needle, at(needle)]).not.toEqual([needle, -1]);
    expect(order.map(at)).toEqual([...order.map(at)].sort((a: number, b: number) => a - b));
    expect(page).toMatch(/id="direct-label"[^>]*data-ko="주소로 직접 연결">Connect by address</);
    expect(page).toMatch(/id="offline-title"[^>]*data-ko="인터넷에 연결할 수 없어요"[^>]*>Can't connect to the internet</);
    expect(page.split('class="pc-list"').length - 1).toBe(2);
  });

  it("keeps the SSH field behind its row, as the SSH tab's Add by address keeps its field", () => {
    expect(page).toMatch(/<button type="button" class="way" id="ssh-way" aria-expanded="false" aria-controls="ssh-add">/);
    expect(page).toMatch(/<div id="ssh-add"[^>]*hidden>/);
  });
});

describe("the app's pages as the app carries them", () => {
  it("hold the address rules with nothing to fetch but the files beside them, and the lines the native builds read", () => withTempDir("app-pages-", async (www) => {
    await writePages(www);
    const built = (file: string) => readFileSync(join(www, file), "utf8");
    const imports = (code: string) => new Bun.Transpiler({ loader: "js" }).scanImports(code).map(({ path }) => path);
    expect(imports(built("shell.js"))).toEqual(["./pc-address.js"]);
    expect(imports(built("pc-address.js"))).toEqual([]);
    // the lines check-hosted-origin.sh and Gradle match, and the one build-web.ts swaps
    for (const line of ['export const APP_ORIGIN = "https://app.ovis.sh";', 'export const APP_HOME = "hosted";', "export const ACCOUNT_SIGN_IN = true;"]) expect(built("shell.js").split("\n")).toContain(line);
    const check = spawnSync("sh", [join(import.meta.dir, "../apps/mobile/ios/check-hosted-origin.sh"), join(www, "shell.js"), APP_ORIGIN, APP_HOME, "hosted", join(www, "no-shell"), "build", "sh.ovis.app"], { encoding: "utf8" });
    expect([check.status, check.stdout]).toEqual([0, ""]);
    // error.html is served alone: its styles, its picture and its rules are in it
    expect([...built("error.html").matchAll(/(?:src|href)="(?!data:)([^"]*)"/g)].map(([, to]) => to)).toEqual([]);
    const scripts = [...built("error.html").matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(([, script]) => script!);
    expect(scripts.map(imports)).toEqual([[]]);
  }));
});

describe("the hosted page's typeface on the app's own pages", () => {
  it("points each chunk of upstream's stylesheet at the file the demo carries, and fails for one it does not", () => withTempDir("pretendard-", (dir) => {
    mkdirSync(join(dir, "demo/assets"), { recursive: true });
    for (const file of ["PretendardVariable.subset.1-Ab12_x.woff2", "PretendardVariable.subset.10-Zz9.woff2", "index-Q1.js"]) writeFileSync(join(dir, "demo/assets", file), "");
    const face = (n: number) => `@font-face { src: url(./woff2-dynamic-subset/PretendardVariable.subset.${n}.woff2) format('woff2-variations'); }\n`;
    writeFileSync(join(dir, "source.css"), face(1) + face(10));
    expect(pretendardCss(join(dir, "source.css"), join(dir, "demo"))).toBe(
      "@font-face { src: url(./demo/assets/PretendardVariable.subset.1-Ab12_x.woff2) format('woff2-variations'); }\n" +
      "@font-face { src: url(./demo/assets/PretendardVariable.subset.10-Zz9.woff2) format('woff2-variations'); }\n");
    writeFileSync(join(dir, "source.css"), face(2));
    expect(() => pretendardCss(join(dir, "source.css"), join(dir, "demo"))).toThrow("the demo carries no PretendardVariable.subset.2.woff2");
  }));

  it("is linked by the connect page, which carries the stack's first family", () => {
    expect(readFileSync(join(import.meta.dir, "../apps/mobile/web/index.html"), "utf8")).toContain('<link rel="stylesheet" href="pretendard.css">');
    expect(readFileSync(join(import.meta.dir, "../apps/mobile/web/shell.css"), "utf8")).toContain('--font-ui: "Pretendard Variable"');
  });
});

describe("the app's own words", () => {
  const app = join(import.meta.dir, "../apps/mobile");
  /** every text file under apps/mobile/ that a person reads or that the stores show, the build's own output left out */
  const texts = ["web/*.html", "web/*.js", "store/*.md", "ios/App/App/Info.plist", "ios/App/App/*.lproj/*.strings", "android/app/src/main/res/values*/*.xml"]
    .flatMap((pattern) => [...new Bun.Glob(pattern).scanSync({ cwd: app })]);

  it("name the PC's screen the hosted app names: Settings → Devices and PCs → Add a connection", () => {
    expect(texts.length).toBeGreaterThan(5);
    const stale = texts.filter((file) => /Phone (&|&amp;|and) devices|폰 및 기기/.test(readFileSync(join(app, file), "utf8")));
    expect(stale).toEqual([]);
    expect(readFileSync(join(app, "ios/App/App/Info.plist"), "utf8")).toContain("Settings → Devices and PCs → Add a connection");
    expect(readFileSync(join(app, "ios/App/App/ko.lproj/InfoPlist.strings"), "utf8")).toContain("설정 → 기기와 PC → 연결 추가");
  });

  it("say PC, not machine, in Korean", () => {
    expect(texts.filter((file) => readFileSync(join(app, file), "utf8").includes("머신"))).toEqual([]);
  });

  it("keep the pages in one register, 해요체, as the hosted connect screens", () => {
    // a sentence that ends in 합니다체 (…습니다, …입니다, …합니까) anywhere in the pages' Korean
    const formal = [...new Bun.Glob("*.{html,js}").scanSync({ cwd: join(app, "web") })].flatMap((file) =>
      [...readFileSync(join(app, "web", file), "utf8").matchAll(/[가-힣]*(?:니다|니까)(?=[.,:?!)」"'\x60\s]|$)/gm)].map(([match]) => `${file}: ${match}`));
    expect(formal).toEqual([]);
  });
});

describe("the SSH tab's one field", () => {
  it("takes user@host, with a port or ssh://, as SSH", () => {
    expect(sshOrAddress(" me@my-server.example.com ")).toEqual({ ssh: { user: "me", host: "my-server.example.com", port: 22 } });
    expect(sshOrAddress("pi@192.168.0.20:2222")).toEqual({ ssh: { user: "pi", host: "192.168.0.20", port: 2222 } });
    expect(sshOrAddress("ssh://dev@nas.tail1e211e.ts.net/")).toEqual({ ssh: { user: "dev", host: "nas.tail1e211e.ts.net", port: 22 } });
    expect(sshOrAddress("me@[fd7a:115c:a1e0::1]:22")).toEqual({ ssh: { user: "me", host: "fd7a:115c:a1e0::1", port: 22 } });
  });

  it("leaves every other text an address to open, an https PC's among them", () => {
    for (const text of ["https://my-pc.example.com", "https://my-pc.tailnet.ts.net", "http://me@my-pc:7317", "my-pc.local", "me@host:70000", "me@host/path", "demo"]) {
      expect(sshOrAddress(text)).toEqual({ address: text });
    }
  });
});

describe("each connect tab's saved PCs", () => {
  const relayPc = `https://app.ovis.sh/s/${SERVER_ID}/`;
  const saved = ["http://100.101.12.7:7317", "https://nas.tail1e211e.ts.net", "http://192.168.0.10:7317", relayPc, "https://app.ovis.sh", "http://127.0.0.1:41234", "not an address"];
  const names = { "http://100.101.12.7:7317": "home-server", "http://192.168.0.10:7317": "desk", [relayPc]: "Studio PC" };
  const ssh = { "http://127.0.0.1:41234": { label: "pi@nas" } };

  it("lists the PCs paired over the relay on the relay tab, under its sign-in, and not the app's own front page", () => {
    expect(tabPcs(saved, "relay", names, ssh)).toEqual([{ origin: relayPc, label: "Studio PC", way: "relay" }]);
  });

  it("names a PC by its saved name, else what its address says: a relay PC by its id, never the app's host", () => {
    expect(savedPcLabel(relayPc, {}, {})).toBe("0123456789ab");
    expect(savedPcLabel("https://nas.tail1e211e.ts.net", {}, {})).toBe("nas");
    // a Tailscale IP is no name to shorten: its first word would be "100" for every PC
    expect(savedPcLabel("http://100.101.12.7:7317", {}, {})).toBe("100.101.12.7:7317");
    expect(savedPcLabel("http://192.168.0.10:7317", {}, {})).toBe("192.168.0.10:7317");
    expect(savedPcLabel("http://127.0.0.1:41234", {}, ssh)).toBe("pi@nas");
    expect(savedPcLabel(relayPc, names, {})).toBe("Studio PC");
  });

  it("lists the PCs opened at a Tailscale address on the Tailscale tab, by their saved name or their host's first word", () => {
    expect(tabPcs(saved, "tailscale", names, ssh)).toEqual([
      { origin: "http://100.101.12.7:7317", label: "home-server", way: "tailscale" },
      { origin: "https://nas.tail1e211e.ts.net", label: "nas", way: "tailscale" },
    ]);
  });

  it("lists on the SSH tab, as one list, the PCs added over SSH and those opened at any other address, and one saved unreadable to forget", () => {
    expect(tabPcs(saved, "ssh", names, ssh)).toEqual([
      { origin: "http://192.168.0.10:7317", label: "desk", way: "address" },
      { origin: "http://127.0.0.1:41234", label: "pi@nas", way: "ssh" },
      { origin: "not an address", label: "not an address", way: "broken" },
    ]);
  });

  it("lists each PC in one list at most, and every saved one but the app's own front page in some list", () => {
    const listed = ["relay", "tailscale", "ssh"].flatMap((tab) => tabPcs(saved, tab, names, ssh).map((pc: { origin: string }) => pc.origin));
    expect(new Set(listed).size).toBe(listed.length);
    expect(new Set(listed)).toEqual(new Set(saved.filter((origin) => origin !== "https://app.ovis.sh")));
  });
});

describe("relay pairing links", () => {
  it("opens an offer on the app's origin at its scope, the fragment kept, labelled from the offer", () => {
    const url = encodeOffer(offer, APP_ORIGIN);
    expect(APP_ORIGIN).toBe("https://app.ovis.sh");
    expect(link(url)).toEqual({ url, scope: `https://app.ovis.sh/s/${SERVER_ID}/`, name: "Studio PC" });
  });

  it("takes the configured app origin, and an offer without a name or a scope without its slash", () => {
    const origin = "https://shell.example.ts.net:18921";
    const { name: _, ...unnamed } = offer;
    const url = encodeOffer(unnamed, origin);
    const fragment = url.slice(url.indexOf("#"));
    expect(link(url, origin)).toEqual({ url, scope: `${origin}/s/${SERVER_ID}/`, name: undefined });
    expect(link(`${origin}/s/${SERVER_ID}${fragment}`, origin)).toEqual({ url, scope: `${origin}/s/${SERVER_ID}/`, name: undefined });
    expect(link(url)).toEqual({ error: "foreign-offer" });
  });

  it("reopens a saved relay PC by its scope", () => {
    const scope = `https://app.ovis.sh/s/${SERVER_ID}/`;
    expect(link(scope)).toEqual({ url: scope, scope, name: undefined });
  });

  it("opens a PC's page that asks for a provider's sign-in first, with that fragment kept, and no other fragment", () => {
    const scope = `https://app.ovis.sh/s/${SERVER_ID}/`;
    expect(link(`${scope}#sign-in=github`)).toEqual({ url: `${scope}#sign-in=github`, scope, name: undefined });
    for (const text of [`${scope}#sign-in=`, `${scope}#sign-in=github&pane=w1`, `${scope}#sign-in=GitHub`]) {
      expect([text, link(text)]).toEqual([text, { error: "not-a-pc" }]);
    }
  });

  it("refuses an offer on any other origin", () => {
    const fragment = encodeOffer(offer, APP_ORIGIN).split("#")[1];
    for (const text of [
      `https://evil.example/s/${SERVER_ID}/#${fragment}`,
      `https://evil.example/#${fragment}`,
      `http://app.ovis.sh/s/${SERVER_ID}/#${fragment}`,
      `https://app.ovis.sh.evil.example/s/${SERVER_ID}/#${fragment}`,
      `https://app.ovis.sh:8443/s/${SERVER_ID}/#${fragment}`,
      `https://evil.example/#offer=`,
    ]) expect([text, link(text)]).toEqual([text, { error: "foreign-offer" }]);
  });

  it("says an account service's sign-in link, the QR code a PC shows while it signs in, is no PC, on any service", () => {
    for (const text of ["https://account.ovis.sh/link?code=ABCD-EFGH", "https://account-staging.example.workers.dev/link?code=WXYZ-2345", "http://127.0.0.1:8787/link?code=ABCD"]) {
      expect([text, link(text)]).toEqual([text, { error: "sign-in-code" }]);
    }
    for (const text of ["https://account.ovis.sh/", "https://account.ovis.sh/link", "https://account.ovis.sh/link?code=abcd-efgh", "https://account.ovis.sh/link?code=ABCD&next=1"]) {
      expect([text, link(text)]).toEqual([text, null]);
    }
  });

  it("refuses an offer that is malformed or names another PC, and the app's other pages", () => {
    const fragment = encodeOffer(offer, APP_ORIGIN).split("#")[1];
    const other = "fedcba9876543210fedcba9876543210";
    const json = (value: unknown) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    for (const text of [
      `https://app.ovis.sh/s/${other}/#${fragment}`,
      `https://app.ovis.sh/s/${SERVER_ID}/#offer=`,
      `https://app.ovis.sh/s/${SERVER_ID}/#offer=not*base64`,
      `https://app.ovis.sh/s/${SERVER_ID}/#offer=${json([1])}`,
      `https://app.ovis.sh/s/${SERVER_ID}/#offer=${json({ ...offer, v: 2 })}`,
      `https://app.ovis.sh/s/${SERVER_ID}/#offer=${json({ ...offer, name: "x".repeat(65) })}`,
      `https://app.ovis.sh/s/${SERVER_ID}/#offer=${"A".repeat(2049)}`,
    ]) expect([text, link(text)]).toEqual([text, { error: "bad-offer" }]);
    for (const text of ["https://app.ovis.sh/", `https://app.ovis.sh/s/${SERVER_ID.toUpperCase()}/`, `https://app.ovis.sh/s/${SERVER_ID}/sw.js`, `https://app.ovis.sh/s/${SERVER_ID}/#pair`]) {
      expect([text, link(text)]).toEqual([text, { error: "not-a-pc" }]);
    }
  });

  it("leaves a PC's own address to open as before", () => {
    for (const text of ["https://pc.tail1234.ts.net", "100.64.0.1:7421/?pair=123456", "https://pc.example.com/#settings"]) {
      expect([text, link(text)]).toEqual([text, null]);
    }
  });
});

describe("why an address did not open", () => {
  it("tells this phone's own addresses, which never reach the PC", () => {
    for (const text of ["localhost:17531", "http://127.0.0.1:17531", "http://127.1.2.3/", "http://[::1]:7317", "https://app.localhost"]) {
      expect([text, loopbackHost(parseAddress(text).hostname)]).toEqual([text, true]);
    }
    for (const text of ["192.168.0.10:7317", "https://my-pc.tail1234.ts.net", "http://128.0.0.1/"]) {
      expect([text, loopbackHost(parseAddress(text).hostname)]).toEqual([text, false]);
    }
  });

  it("tells Tailscale addresses as error.html does", () => {
    for (const text of ["100.64.0.1:7317", "100.127.255.1", "https://pc.tail1234.ts.net", "http://[fd7a:115c:a1e0::1]:7317"]) {
      expect([text, tailnetHost(parseAddress(text).hostname)]).toEqual([text, true]);
    }
    for (const text of ["100.63.0.1", "100.128.0.1", "192.168.0.10", "https://ts.net.example.com"]) {
      expect([text, tailnetHost(parseAddress(text).hostname)]).toEqual([text, false]);
    }
  });

  it("tells home network and tailnet addresses from public servers, as error.html does", () => {
    for (const text of ["192.168.0.10:7317", "10.0.2.2:7317", "172.20.1.1", "169.254.1.2", "100.64.0.1", "localhost:17531", "http://[fd00::1]:7317", "http://[fe80::1]/", "http://studio:7317", "https://pc.local", "https://pc.home.arpa", "https://pc.tail1234.ts.net"]) {
      expect([text, homeHost(parseAddress(text).hostname)]).toEqual([text, true]);
    }
    for (const text of ["https://herdr.theworld.codes", "8.8.8.8", "172.32.0.1", "100.128.0.1", "http://[2001:db8::1]/", "https://local.example.com"]) {
      expect([text, homeHost(parseAddress(text).hostname)]).toEqual([text, false]);
    }
  });

  it("explains a timeout differently for a home network address and a public server", () => {
    const home = openFailure(parseAddress("192.168.77.20:7317"), "timeout", "x").replace("192.168.77.20:7317", "HOST");
    const server = openFailure(parseAddress("https://herdr.example.com"), "timeout", "x").replace("herdr.example.com", "HOST");
    expect(server).not.toBe(home);
  });

  it("keeps the loading spinner the native apps wait on in index.html's root", () => {
    // MainActivity (PAGE_SCRIPT) lifts its cover once #root no longer holds .boot: a page whose
    // root starts without it would lift the cover before the client is up
    const page = readFileSync(join(import.meta.dir, "../apps/web/index.html"), "utf8");
    expect(page).toMatch(/<div id="root">\s*<div class="boot"/);
  });

  it("says nothing for a cancelled open and something for every other refusal", () => {
    const url = parseAddress("192.168.77.20:7317");
    expect(openFailure(url, "cancelled", "Cancelled")).toBe("");
    for (const code of ["not-ovis", "refused", "timeout", "unknown-host", "no-answer", undefined]) {
      expect([code, openFailure(url, code, "x").length > 0]).toEqual([code, true]);
    }
  });

  it("tells each refusal apart, and adds to it where the address says more", () => {
    // the words with the address taken out, so two addresses compare by what is said of them
    const said = (address: string, code: string | undefined, message = "x") => {
      const url = parseAddress(address)!;
      return openFailure(url, code, message).replaceAll(url.host, "HOST").replaceAll(url.hostname, "HOST");
    };
    const codes = ["not-ovis", "refused", "timeout", "unknown-host", "no-answer"];
    expect(new Set(codes.map((code) => said("192.168.77.20:7317", code))).size).toBe(codes.length);
    // an address of the phone itself: the plain refusal, then that it is not the PC (127.0.0.2, as the words name 127.0.0.1)
    const plain = said("192.168.77.20:7317", "refused");
    const loopback = said("127.0.0.2:7317", "refused");
    expect([loopback.startsWith(plain), loopback.length > plain.length]).toEqual([true, true]);
    // a Tailscale address: what a home network address gets, then Tailscale's hint
    for (const code of ["timeout", "unknown-host", "no-answer"]) {
      const home = said("http://desk.lan:7317", code);
      const tailnet = said("http://desk.tail1234.ts.net:7317", code);
      expect([code, tailnet.startsWith(home), tailnet.length > home.length]).toEqual([code, true, true]);
    }
    // what only the failure itself tells: an unknown one's message, a not-Ovis answer's status (and nothing else)
    expect(said("192.168.77.20:7317", undefined, "socket hang up")).toContain("socket hang up");
    expect(said("192.168.77.20:7317", "not-ovis", "HTTP 404")).toContain("HTTP 404");
    expect(said("192.168.77.20:7317", "not-ovis", "socket hang up")).not.toContain("socket hang up");
  });
});

// The phone page (apps/mobile/web/shell.js) and the web client on the same addresses: the same answers, and today's
// differences between them, each written out as it is.

/** The web client's own reading of the same addresses. */
const web = { addressOf, openFailureText, publicHttp: webPublicHttp, signInCode: webSignInCode, sshTarget, phoneSavedPcs, loopbackHost: isLoopbackHost, tailnetHost: webTailnetHost };
/** The web client's words in English, as its `t` gives them. */
const english = ((text: string, values: Record<string, string | number> = {}) => text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))) as Translate;

type Kind = "phone" | "tailnet" | "home" | "public";
/** Hosts as a URL names them, and what each one is. */
const HOSTS: readonly (readonly [string, Kind])[] = [
  ["localhost", "phone"], ["app.localhost", "phone"], ["127.0.0.1", "phone"], ["127.1.2.3", "phone"], ["[::1]", "phone"],
  ["100.64.0.1", "tailnet"], ["100.127.255.1", "tailnet"], ["pc.tail1234.ts.net", "tailnet"], ["[fd7a:115c:a1e0::1]", "tailnet"],
  ["10.0.2.2", "home"], ["172.16.0.1", "home"], ["172.31.255.1", "home"], ["192.168.0.10", "home"], ["169.254.1.2", "home"],
  ["[fd00::1]", "home"], ["[fc00::1]", "home"], ["[fe80::1]", "home"], ["[febf::1]", "home"],
  ["studio", "home"], ["pc.local", "home"], ["pc.lan", "home"], ["pc.home.arpa", "home"], ["pc.internal", "home"],
  ["8.8.8.8", "public"], ["100.63.0.1", "public"], ["100.128.0.1", "public"], ["172.15.0.1", "public"], ["172.32.0.1", "public"], ["192.169.0.1", "public"], ["128.0.0.1", "public"],
  ["[2001:db8::1]", "public"], ["[fec0::1]", "public"], ["[::ffff:7f00:1]", "public"],
  ["ovis.example.com", "public"], ["local.example.com", "public"], ["ts.net.example.com", "public"], ["localhost.example.com", "public"], ["10.0.0.1.example.com", "public"],
];

describe("what an address's host is, to both", () => {
  it("is the same to the phone page and the web client", () => {
    for (const [host, kind] of HOSTS) {
      const url = new URL(`http://${host}:7317`);
      expect([host, url.hostname]).toEqual([host, host]);
      const home = kind !== "public";
      expect([host, homeHost(host), publicHttp(url), web.publicHttp(url)]).toEqual([host, home, !home, !home]);
      expect([host, tailnetHost(host), web.tailnetHost(host)]).toEqual([host, kind === "tailnet", kind === "tailnet"]);
      expect([host, loopbackHost(host), web.loopbackHost(host)]).toEqual([host, kind === "phone", kind === "phone"]);
      expect([host, publicHttp(new URL(`https://${host}`)), web.publicHttp(new URL(`https://${host}`))]).toEqual([host, false, false]);
    }
  });

  it("reads capitals in a typed address as the URL writes them", () => {
    for (const text of ["http://LOCALHOST:7317", "http://PC.Tail1234.TS.NET", "http://Studio.LOCAL", "http://[FD7A:115C:A1E0::1]"]) {
      expect([text, publicHttp(parseAddress(text)), web.publicHttp(web.addressOf(text)!)]).toEqual([text, false, false]);
    }
  });

  it("differs for a public name that starts with 127.: this phone itself to the web client only", () => {
    for (const host of ["127.0.0.1.example.com", "127.example.com"]) {
      expect([host, loopbackHost(host), web.loopbackHost(host)]).toEqual([host, false, true]);
      // and neither takes it for a home address
      const url = new URL(`http://${host}`);
      expect([host, homeHost(host), publicHttp(url), web.publicHttp(url)]).toEqual([host, false, true, true]);
    }
  });
});

describe("a typed address, to both", () => {
  it("opens the same URL from both", () => {
    for (const [text, href] of [
      [" my-pc.tailnet.ts.net ", "https://my-pc.tailnet.ts.net/"],
      ["192.168.0.12:7421", "http://192.168.0.12:7421/"],
      ["100.64.0.1:7421/?pair=123456", "http://100.64.0.1:7421/?pair=123456"],
      ["192.168.0.12?pair=1", "http://192.168.0.12/?pair=1"],
      ["1.2.3.4.example.com", "https://1.2.3.4.example.com/"],
      ["localhost:7317", "https://localhost:7317/"],
      ["studio", "https://studio/"],
      ["demo", "https://demo/"],
      ["HTTP://Studio:7317", "http://studio:7317/"],
      ["http://me@my-pc:7317", "http://me@my-pc:7317/"],
      ["me@my-pc", "https://me@my-pc/"],
      ["[::1]:7317", "https://[::1]:7317/"],
      ["", null], ["   ", null], ["ftp://pc.local", null], ["ssh://me@pc", null], ["http://", null], ["my pc", null], ["pc.local:99999", null], ["999.1.1.1", null],
    ] as const) {
      expect([text, parseAddress(text)?.href ?? null, web.addressOf(text)?.href ?? null]).toEqual([text, href, href]);
    }
  });

  it("differs for a scheme without its slashes: a host named after the scheme to the phone page, no address to the web client", () => {
    for (const [text, href] of [
      ["http:/pc.local", "https://http/pc.local"],
      ["https:pc.local", null],
      ["pc.local:/x", "https://pc.local/x"],
      ["mailto:me@pc.local", "https://mailto:me@pc.local/"],
    ] as const) {
      expect([text, parseAddress(text)?.href ?? null, web.addressOf(text)?.href ?? null]).toEqual([text, href, null]);
    }
  });
});

describe("a typed SSH login, to both", () => {
  it("is the same login to both", () => {
    for (const [text, user, host, port, target] of [
      [" me@studio.lan ", "me", "studio.lan", 22, "me@studio.lan"],
      ["pi@192.168.0.20:2222", "pi", "192.168.0.20", 2222, "pi@192.168.0.20:2222"],
      ["ssh://dev@nas.tail1.ts.net/", "dev", "nas.tail1.ts.net", 22, "dev@nas.tail1.ts.net"],
      ["SSH://dev@NAS:22", "dev", "NAS", 22, "dev@NAS"],
      ["me@[fd7a:115c:a1e0::1]:2200", "me", "fd7a:115c:a1e0::1", 2200, "me@[fd7a:115c:a1e0::1]:2200"],
      ["me@[1.2]", "me", "1.2", 22, "me@[1.2]"],
      ["me@host:65535", "me", "host", 65535, "me@host:65535"],
    ] as const) {
      expect([text, sshOrAddress(text), web.sshTarget(text)]).toEqual([text, { ssh: { user, host, port } }, target]);
    }
  });

  it("is no login to either", () => {
    for (const text of ["", "studio.lan", "https://me@studio.lan", "me@host:0", "me@host:65536", "me@host/path", "me@@host", "me@fd7a::1", "me @host"]) {
      expect([text, sshOrAddress(` ${text} `), web.sshTarget(` ${text} `)]).toEqual([text, { address: text }, null]);
    }
  });
});

describe("an account service's sign-in link, to both", () => {
  it("is one to both, or to neither", () => {
    for (const [text, is] of [
      ["https://account.ovis.sh/link?code=ABCD-EFGH", true], ["http://127.0.0.1:8787/link?code=ABCD", true], ["https://account.ovis.sh/link?code=ABCD#x", true],
      ["https://account.ovis.sh/", false], ["https://account.ovis.sh/link", false], ["https://account.ovis.sh/link/?code=ABCD", false], ["https://account.ovis.sh/link?code=", false],
      ["https://account.ovis.sh/link?code=abcd-efgh", false], ["https://account.ovis.sh/link?code=ABC", false], ["https://account.ovis.sh/link?code=ABCDEFGHIJKLMNOPQ", false],
      ["https://account.ovis.sh/link?code=ABCD&next=1", false], ["https://account.ovis.sh/link?code=ABCD&code=EFGH", false],
    ] as const) {
      expect([text, signInCode(new URL(text)), web.signInCode(new URL(text))]).toEqual([text, is, is]);
    }
  });
});

describe("a saved PC, to both", () => {
  const APP = "https://app.ovis.sh";
  const RELAY = `${APP}/s/0123456789abcdef0123456789abcdef/`;
  const SSH = "http://127.0.0.1:47320";
  /** the phone page's three lists as one, in the order saved */
  const phoneList = (saved: readonly string[], names: Record<string, string>, ssh: Record<string, { label: string }>) => {
    const pcs = ["relay", "tailscale", "ssh"].flatMap((list) => tabPcs(saved, list, names, ssh) as { origin: string; label: string; way: string }[]);
    return saved.flatMap((origin) => pcs.filter((pc) => pc.origin === origin).map((pc) => [pc.origin, pc.label, pc.way]));
  };
  const webList = (saved: readonly string[], names: Record<string, string>) => web.phoneSavedPcs(saved, names, APP).map((pc) => [pc.origin, pc.name, pc.way]);

  it("has the same name and way in both", () => {
    const saved = ["http://100.101.12.7:7317", "https://nas.tail1234.ts.net", "https://nas.tail1234.ts.net:8443", "http://192.168.0.10:7317", "https://ovis.example.com", "http://[fd00::1]:7317", "http://studio:7317", SSH];
    const names = { "http://192.168.0.10:7317": "desk", "http://studio:7317": "", [SSH]: "me@studio" };
    const shown = [
      ["http://100.101.12.7:7317", "100.101.12.7:7317", "tailscale"], ["https://nas.tail1234.ts.net", "nas", "tailscale"], ["https://nas.tail1234.ts.net:8443", "nas", "tailscale"],
      ["http://192.168.0.10:7317", "desk", "address"], ["https://ovis.example.com", "ovis.example.com", "address"], ["http://[fd00::1]:7317", "[fd00::1]:7317", "address"],
      ["http://studio:7317", "studio:7317", "address"], [SSH, "me@studio", "ssh"],
    ];
    expect(phoneList(saved, names, { [SSH]: { label: "me@studio" } })).toEqual(shown);
    expect(webList(saved, names)).toEqual(shown);
  });

  it("differs for a loopback address with no SSH PC behind it, a relay PC and an entry saved unreadable", () => {
    const saved = [SSH, RELAY, APP, "not an address"];
    expect(phoneList(saved, {}, {})).toEqual([[SSH, "127.0.0.1:47320", "address"], [RELAY, "0123456789ab", "relay"], ["not an address", "not an address", "broken"]]);
    expect(webList(saved, {})).toEqual([[SSH, "127.0.0.1:47320", "ssh"]]);
  });
});

describe("why an address did not open, to both", () => {
  const TAILSCALE = " This is a Tailscale address, and Tailscale may be off on this phone: turn it on in the Tailscale app.";
  const PHONE_ITSELF = " On a phone, localhost and 127.0.0.1 are the phone itself, not your PC.";
  /** where each says the PC shows its address */
  const PHONE_PLACE = "Settings → Devices and PCs → Add a connection";
  const WEB_PLACE = "Settings → PCs & devices";
  const phoneSays = (text: string, code: string | undefined, message: string | undefined = "x"): string => openFailure(new URL(text), code, message);
  const webSays = (text: string, code: string | undefined, message = "x"): string => web.openFailureText(english, new URL(text), code, message);
  /** what both say, `PLACE` standing for the one name they do not share */
  const both = (text: string, code: string, said: string, message?: string) => {
    expect([text, code, phoneSays(text, code, message)]).toEqual([text, code, said.replace("PLACE", PHONE_PLACE)]);
    expect([text, code, webSays(text, code, message)]).toEqual([text, code, said.replace("PLACE", WEB_PLACE)]);
  };
  const LAN = "http://192.168.0.10:7317", TAILNET = "https://desk.tail1234.ts.net", LOCAL = "http://localhost:7317", PUBLIC = "https://ovis.example.com";

  it("is the same words from both, but for where the PC shows its address", () => {
    both(LAN, "cancelled", "");
    const notOvis = (status: string) => `192.168.0.10:7317 answered${status}, but it is not Ovis: another web server, or herdr itself, which the app cannot open. Open the address Ovis shows under PLACE on the PC.`;
    both(LAN, "not-ovis", notOvis(" (HTTP 404)"), "HTTP 404");
    both(LAN, "not-ovis", notOvis(""), "socket hang up");
    both(LAN, "not-ovis", notOvis(""), "HTTP 404 Not Found");
    const refused = (host: string) => `${host} refused the connection: nothing listens there. Ovis has to run on the PC (herdr alone is not enough), and by default it listens only on the PC itself (127.0.0.1). Open the address Ovis shows under PLACE on the PC.`;
    both(LAN, "refused", refused("192.168.0.10:7317"));
    both(TAILNET, "refused", refused("desk.tail1234.ts.net"));
    both(LOCAL, "refused", refused("localhost:7317") + PHONE_ITSELF);
    const slow = (host: string) => `${host} did not answer within 20 seconds. The PC may be off, or out of this phone's reach: a home network address does not open over mobile data or another Wi-Fi, and a firewall on the PC can block the port.`;
    both(LAN, "timeout", slow("192.168.0.10:7317"));
    both(TAILNET, "timeout", slow("desk.tail1234.ts.net") + TAILSCALE);
    both("http://[fd7a:115c:a1e0::1]:7317", "timeout", slow("[fd7a:115c:a1e0::1]:7317") + TAILSCALE);
    both(PUBLIC, "timeout", "Nothing came back from ovis.example.com within 20 seconds. The server may be down, or this phone's connection (or a VPN on it) may not reach it.");
    const unknown = (name: string) => `${name} was not found. Check the name, or open the address Ovis shows under PLACE on the PC.`;
    both("http://studio:7317", "unknown-host", unknown("studio"));
    both(TAILNET, "unknown-host", unknown("desk.tail1234.ts.net") + TAILSCALE);
  });

  it("differs for no way to the host (no-answer), which the phone page does not know, and for any other reason", () => {
    for (const code of ["no-answer", "other", undefined]) {
      expect([code, phoneSays(LAN, code, "No route to host")]).toEqual([code, "192.168.0.10:7317 could not be reached: No route to host"]);
      expect([code, phoneSays(TAILNET, code, "No route to host")]).toEqual([code, `desk.tail1234.ts.net could not be reached: No route to host${TAILSCALE}`]);
    }
    const noWay = (host: string) => `This phone has no way to ${host} right now: the PC may be off, or this phone's network (mobile data, another Wi-Fi, or a VPN) does not reach it.`;
    expect(webSays(LAN, "no-answer")).toBe(noWay("192.168.0.10:7317"));
    expect(webSays(TAILNET, "no-answer")).toBe(noWay("desk.tail1234.ts.net") + TAILSCALE);
    for (const code of ["other", undefined]) {
      expect([code, webSays(LAN, code)]).toEqual([code, "192.168.0.10:7317 could not be opened. Check the address, and that Ovis runs on that PC."]);
      expect([code, webSays(TAILNET, code)]).toEqual([code, `desk.tail1234.ts.net could not be opened. Check the address, and that Ovis runs on that PC.${TAILSCALE}`]);
    }
  });

  it("differs for a refusal at a public name that starts with 127.", () => {
    expect(phoneSays("http://127.example.com", "refused")).not.toContain(PHONE_ITSELF);
    expect(webSays("http://127.example.com", "refused")).toContain(PHONE_ITSELF);
  });
});

describe("the PCs an SSH PC knows", () => {
  const from = { origin: "http://127.0.0.1:47320", user: "me", host: "desk.tail1e211e.ts.net", port: 22 };
  const known = {
    candidates: { pcs: [
      { name: "desk", destination: "desk.tail1e211e.ts.net", detail: "desk.tail1e211e.ts.net", source: "tailscale" },
      { name: "nas", destination: "nas.tail1e211e.ts.net", detail: "nas.tail1e211e.ts.net", source: "tailscale" },
      { name: "lab", destination: "lab", detail: "root@lab.example", source: "ssh_config" },
      { name: "bare", destination: "bare", detail: "bare.example", source: "ssh_config" },
      { name: "alias", destination: "alias", detail: null, source: "ssh_config" },
    ] },
    machines: { machines: [
      { kind: "ssh", name: "vps", target: { destination: "can@10.0.0.7", port: 2222 } },
      { kind: "ssh", name: "aliased", target: { destination: "vps" } },
      { kind: "relay", name: "far" },
      { kind: "ssh", name: "again", target: { destination: "root@lab.example" } },
    ] },
  };

  it("offers each as a login the phone can reach: a Tailscale PC as the same user, an ssh config host by its user@hostname, a PC it added by its target", () => {
    expect(knownLogins(known, from)).toEqual([
      { user: "me", host: "nas.tail1e211e.ts.net", port: 22, name: "nas", source: "tailscale" },
      { user: "root", host: "lab.example", port: 22, name: "lab", source: "ssh_config" },
      { user: "can", host: "10.0.0.7", port: 2222, name: "vps", source: "pc" },
    ]);
  });

  it("leaves out the PCs already on this phone, and reads nothing from an answer that is not one", () => {
    expect(knownLogins(known, from, [{ user: "root", host: "LAB.example", port: 22 }]).map((login: { name: string }) => login.name)).toEqual(["nas", "vps"]);
    expect(knownLogins({ candidates: null, machines: { error: "x" } }, from)).toEqual([]);
    expect(knownLogins(undefined, from)).toEqual([]);
  });
});

describe("an SSH PC under Manage", () => {
  const pc = { origin: "http://127.0.0.2:47317", host: "studio.lan", port: 22, user: "me", auth: "phone-key", keyType: "", hostKeyAlgorithm: "ssh-ed25519", fingerprint: "SHA256:abc" };

  it("names its address, the pasted key's type, and its confirmed host key", () => {
    const details = sshDetails(pc);
    expect(details.address).toBe("me@studio.lan");
    expect(details.confirmed).toBe(true);
    expect(details.hostKey).toContain("ssh-ed25519 SHA256:abc");
    const pasted = sshDetails({ ...pc, port: 2222, auth: "imported", keyType: "rsa 3072" });
    expect(pasted.address).toBe("me@studio.lan:2222");
    expect(pasted.how).toContain("rsa 3072");
    expect(pasted.how).not.toBe(details.how);
    const tailscale = sshDetails({ ...pc, auth: "tailscale" });
    expect([details.how, pasted.how]).not.toContain(tailscale.how);
  });

  it("is not confirmed once its host key was forgotten", () => {
    const forgotten = sshDetails({ ...pc, hostKeyAlgorithm: "", fingerprint: "" });
    expect(forgotten.confirmed).toBe(false);
    expect(forgotten.hostKey).not.toContain("SHA256:");
  });
});

describe("the hosted origin a build gives the native apps", () => {
  const app = join(import.meta.dir, "../apps/mobile");
  const preview = "https://relay-0510.ovis-app.pages.dev";

  it("takes OVIS_APP_URL only as an https origin with no path", () => {
    expect(appOrigin(undefined)).toBeNull();
    expect(appOrigin("")).toBeNull();
    expect(appOrigin(preview)).toBe(preview);
    expect(appOrigin("https://shell.example.ts.net:8443")).toBe("https://shell.example.ts.net:8443");
    for (const text of ["http://relay-0510.ovis-app.pages.dev", `${preview}/`, `${preview}/s/`, "https://Relay.example", "https://app.ovis.sh:443", "relay-0510.ovis-app.pages.dev"]) {
      expect(() => appOrigin(text)).toThrow("OVIS_APP_URL must be an https origin with no path");
    }
  });

  it("refuses a host that would read differently in the files the native builds take it from", () => {
    // a quote ends the Java string gradle writes; "$(...)" is a build setting an xcconfig expands
    for (const text of ['https://stage"blue.example', "https://stage$(channel).example", "https://[::1]", "https://stage_blue.example"]) {
      expect(() => appOrigin(text)).toThrow("OVIS_APP_URL's host must be a DNS name or an IPv4 address");
    }
    expect(appOrigin("https://100.64.0.1:8443")).toBe("https://100.64.0.1:8443");
  });

  it("fails an iOS build whose bundled pages name another hosted origin than the native code trusts", () => withTempDir("hosted-origin-check-", (dir) => {
    const check = (shellJs: string, origin: string, home = "hosted") => spawnSync("sh", [join(app, "ios/check-hosted-origin.sh"), shellJs, origin, home, "hosted", join(dir, "no-shell"), "build", "sh.ovis.app"], { encoding: "utf8" });
    const shellJs = join(dir, "shell.js");
    writeFileSync(shellJs, `export const ACCOUNT_SIGN_IN = true;\nexport const APP_ORIGIN = ${JSON.stringify(preview)};\nexport const APP_HOME = "hosted";\n`);
    expect(check(shellJs, preview).status).toBe(0);
    const mismatch = check(shellJs, "https://app.ovis.sh");
    expect(mismatch.status).toBe(1);
    expect(mismatch.stdout).toContain(`error: ${shellJs} names ${preview} and OVIS_APP_ORIGIN is https://app.ovis.sh`);
    const missing = check(join(dir, "none.js"), "https://app.ovis.sh");
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain("names no hosted origin");
    // and the first screen the pages were built for is the one the native code opens (OVIS_APP_HOME)
    const otherHome = check(shellJs, preview, "bundled");
    expect(otherHome.status).toBe(1);
    expect(otherHome.stdout).toContain(`error: ${shellJs} was built for the hosted first screen and OVIS_APP_HOME is bundled`);
    const bundled = join(dir, "bundled.js");
    writeFileSync(bundled, `export const APP_ORIGIN = ${JSON.stringify(preview)};\nexport const APP_HOME = "bundled";\n`);
    expect(check(bundled, preview, "bundled").status).toBe(0);
    expect(check(bundled, preview, "hosted").status).toBe(1);
    const older = join(dir, "older.js");
    writeFileSync(older, `export const APP_ORIGIN = ${JSON.stringify(preview)};\n`);
    const noHome = check(older, preview);
    expect(noHome.status).toBe(1);
    expect(noHome.stdout).toContain("was built for no first screen");
  }));

  /** A carried shell as packShell leaves it in apps/mobile/bundled-shell, whole. */
  const carryShell = (carried: string, provenance: Record<string, unknown> = { source: "checkout" }) => {
    mkdirSync(join(carried, "shell/assets"), { recursive: true });
    writeFileSync(join(carried, "shell/index.html"), '<!doctype html><html><head><meta name="ovis-shell" content="relay" />\n<script type="module" src="/assets/index-0123456789.js"></script>\n<link rel="stylesheet" href="/assets/index-abcdefghij.css"></head></html>');
    writeFileSync(join(carried, "shell/assets/index-0123456789.js"), "export {};");
    writeFileSync(join(carried, "shell/assets/index-abcdefghij.css"), "");
    writeFileSync(join(carried, "shell/render.html"), "<!doctype html>");
    writeFileSync(join(carried, "shell-policy.json"), `${JSON.stringify(shellPolicies())}\n`);
    writeFileSync(join(carried, "shell-provenance.json"), `${JSON.stringify(provenance)}\n`);
  };
  const released = { source: "release", tag: "v0.5.10", sha256: "0".repeat(64), revision: "abc", dirty: false };

  it("fails an iOS build whose shell is not where the build says, and a store archive that would load it from the network", () => withTempDir("app-shell-check-", (dir) => {
    const shellJs = join(dir, "shell.js");
    const carried = join(dir, "bundled-shell");
    const check = (shell: string, action = "build", bundle = "sh.ovis.app", origin = "https://app.ovis.sh") => spawnSync("sh", [join(app, "ios/check-hosted-origin.sh"), shellJs, origin, "hosted", shell, carried, action, bundle], { encoding: "utf8" });
    writeFileSync(shellJs, 'export const APP_ORIGIN = "https://app.ovis.sh";\nexport const APP_HOME = "hosted";\n');
    // a bundled build needs the shell `bun run build:web` packed: the page, the render host's file and both policies
    const none = check("bundled");
    expect(none.status).toBe(1);
    expect(none.stdout).toContain(`error: OVIS_APP_SHELL is bundled and ${carried} holds no shell/index.html`);
    carryShell(carried);
    expect(check("bundled").stdout).toBe("");
    expect(check("bundled").status).toBe(0);
    rmSync(join(carried, "shell/render.html"));
    expect(check("bundled").stdout).toContain("holds no shell/render.html");
    carryShell(carried);
    rmSync(join(carried, "shell-policy.json"));
    expect(check("bundled").stdout).toContain("holds no shell-policy.json");
    // a hosted build that still holds another run's shell would ship it unused
    carryShell(carried);
    const stale = check("hosted", "build", "sh.ovis.app.previewqa");
    expect(stale.status).toBe(1);
    expect(stale.stdout).toContain(`error: OVIS_APP_SHELL is hosted and ${carried} still holds a shell from another run`);
    rmSync(carried, { recursive: true });
    // a hosted build runs on a simulator or a phone under any bundle ID, and leaves the folder as it found it
    expect(check("hosted").status).toBe(0);
    expect(existsSync(carried)).toBe(false);
    expect(check("hosted", "build", "sh.ovis.app.previewqa").status).toBe(0);
    expect(check("hosted", "install", "sh.ovis.app.previewqa").status).toBe(0);
    // but is never archived as the store app
    const store = check("hosted", "install");
    expect(store.status).toBe(1);
    expect(store.stdout).toContain("error: this archive of sh.ovis.app would load the shell from the network");
    // the shell is served at the hosted origin's host on the app's own scheme, where localhost is the app's own pages
    writeFileSync(shellJs, 'export const APP_ORIGIN = "https://localhost:8443";\nexport const APP_HOME = "hosted";\n');
    carryShell(carried);
    const own = check("bundled", "build", "sh.ovis.app", "https://localhost:8443");
    expect(own.status).toBe(1);
    expect(own.stdout).toContain("the app's own pages are at that host");
    // and anything else is no build this script knows
    const unset = check("", "build", "sh.ovis.app", "https://localhost:8443");
    expect(unset.status).toBe(1);
    expect(unset.stdout).toContain("error: OVIS_APP_SHELL is empty: it is bundled or hosted");
  }));

  it("fails an iOS build whose carried shell is not whole: its page, the files it starts with, and policies the app can send", () => withTempDir("app-shell-whole-", (dir) => {
    const shellJs = join(dir, "shell.js");
    const carried = join(dir, "bundled-shell");
    const check = () => spawnSync("sh", [join(app, "ios/check-hosted-origin.sh"), shellJs, "https://app.ovis.sh", "hosted", "bundled", carried, "build", "sh.ovis.app.previewqa"], { encoding: "utf8" });
    const broken = (how: () => void, says: string) => {
      rmSync(carried, { recursive: true, force: true });
      carryShell(carried);
      how();
      const result = check();
      expect(result.stdout).toContain(says);
      expect(result.status).toBe(1);
    };
    writeFileSync(shellJs, 'export const APP_ORIGIN = "https://app.ovis.sh";\nexport const APP_HOME = "hosted";\n');
    carryShell(carried);
    expect(check().status).toBe(0);
    // the app's own page packed in the shell's place, or a page from elsewhere
    broken(() => writeFileSync(join(carried, "shell/index.html"), "<!doctype html><title>Connect a PC</title>"), "index.html is not the shell's");
    // a copy that lost a file its page starts with would open blank
    broken(() => rmSync(join(carried, "shell/assets/index-0123456789.js")), "the carried shell lacks assets/index-0123456789.js");
    broken(() => rmSync(join(carried, "shell/assets/index-abcdefghij.css")), "the carried shell lacks assets/index-abcdefghij.css");
    // policies the app cannot read, or a render policy that takes no origin away
    const policies = shellPolicies();
    for (const text of ["", "{}", "not json", JSON.stringify({ page: policies.page }), JSON.stringify({ render: policies.render, page: policies.page }),
      JSON.stringify({ page: policies.page, render: "default-src 'none'" }), JSON.stringify({ page: policies.page, render: "default-src 'none'; report-uri /sandbox" }),
      JSON.stringify({ page: "", render: policies.render }), JSON.stringify(policies, null, 2)]) {
      broken(() => writeFileSync(join(carried, "shell-policy.json"), text), "does not hold the shell's two policies, or its render policy has no sandbox");
    }
    // a sandbox that hands the origin back takes nothing away: a rendered page would be the shell's origin
    for (const render of ["sandbox allow-scripts allow-same-origin; default-src 'none'", "default-src 'none'; Sandbox Allow-Same-Origin", "sandbox allow-same-origin"]) {
      broken(() => writeFileSync(join(carried, "shell-policy.json"), JSON.stringify({ page: policies.page, render })), "has allow-same-origin in its sandbox");
    }
    // the word outside the sandbox directive is not its token
    rmSync(carried, { recursive: true, force: true });
    carryShell(carried);
    writeFileSync(join(carried, "shell-policy.json"), JSON.stringify({ page: policies.page, render: "sandbox allow-scripts; report-uri /allow-same-origin" }));
    expect(check().status).toBe(0);
    // the policies as they are written today pass, the render host's first word being its sandbox
    expect(policies.render.startsWith("sandbox allow-scripts;")).toBe(true);
    expect(policies.render).not.toContain("allow-same-origin");
  }));

  it("archives the store's iOS app only with a release's verified shell, as Gradle packages the Android one", () => withTempDir("app-shell-proof-", (dir) => {
    const shellJs = join(dir, "shell.js");
    const carried = join(dir, "bundled-shell");
    const check = (action: string, bundle: string) => spawnSync("sh", [join(app, "ios/check-hosted-origin.sh"), shellJs, "https://app.ovis.sh", "hosted", "bundled", carried, action, bundle], { encoding: "utf8" });
    writeFileSync(shellJs, 'export const APP_ORIGIN = "https://app.ovis.sh";\nexport const APP_HOME = "hosted";\n');
    carryShell(carried, released);
    expect(check("install", "sh.ovis.app").status).toBe(0);
    for (const proof of [{ source: "checkout" }, { source: "folder" }, { source: "release", tag: "v0.5.10" }, { source: "release", tag: "main", sha256: "0".repeat(64) },
      { source: "release", tag: "v0.5.10", sha256: "abc" }]) {
      carryShell(carried, proof);
      const refused = check("install", "sh.ovis.app");
      expect(refused.status).toBe(1);
      expect(refused.stdout).toContain("error: this archive of sh.ovis.app carries a shell that is no release's");
      // a build to run, and a test app's archive, take any shell
      expect(check("build", "sh.ovis.app").status).toBe(0);
      expect(check("install", "sh.ovis.app.previewqa").status).toBe(0);
    }
    rmSync(join(carried, "shell-provenance.json"));
    expect(check("install", "sh.ovis.app").status).toBe(1);
    // what packShell writes for a release is what the check reads
    const from = join(dir, "dist-shell"), packed = join(dir, "packed");
    mkdirSync(join(from, "assets"), { recursive: true });
    writeFileSync(join(from, "index.html"), `<!doctype html><html><head>${SHELL_META}<script type="module" src="/assets/index-0123456789.js"></script></head></html>`);
    writeFileSync(join(from, "assets/index-0123456789.js"), "export {};");
    writeFileSync(join(from, "render.html"), "<!doctype html>");
    writeFileSync(join(from, "manifest.webmanifest"), "{}");
    writeFileSync(join(from, "_headers"), shellHeaders());
    packShell(from, packed, { source: "release", tag: "v0.5.10", sha256: "f".repeat(64) }, { floor: 0 });
    rmSync(carried, { recursive: true });
    cpSync(packed, carried, { recursive: true });
    const real = check("install", "sh.ovis.app");
    expect(real.stdout).toBe("");
    expect(real.status).toBe(0);
  }));

  it("carries the shell in the iOS app by default, as the Android app does, copied in by a build phase of its own", () => {
    const xcconfig = readFileSync(join(app, "ios/hosted-origin.xcconfig"), "utf8");
    expect(xcconfig).toMatch(/^OVIS_APP_SHELL = bundled$/m);
    // the generated file comes last, so what a run wrote wins
    expect(xcconfig.indexOf("OVIS_APP_SHELL = bundled")).toBeLessThan(xcconfig.indexOf("#include?"));
    expect(readFileSync(join(app, "ios/App/App/Info.plist"), "utf8")).toMatch(/<key>OvisAppShell<\/key>\s*<string>\$\(OVIS_APP_SHELL\)<\/string>/);
    const project = readFileSync(join(app, "ios/App/App.xcodeproj/project.pbxproj"), "utf8");
    // both phases read the one folder build-web.ts packs for every platform (ios/App is the project's folder)
    expect(join("ios/App", "../..", SHELL_ASSETS)).toBe(SHELL_ASSETS);
    expect(project).toContain(`check-hosted-origin.sh\\" \\"$SRCROOT/App/public/shell.js\\" \\"$OVIS_APP_ORIGIN\\" \\"$OVIS_APP_HOME\\" \\"$OVIS_APP_SHELL\\" \\"$SRCROOT/../../${SHELL_ASSETS}\\" \\"$ACTION\\" \\"$PRODUCT_BUNDLE_IDENTIFIER\\"`);
    expect(project).toContain(`carry-shell.sh\\" \\"$OVIS_APP_SHELL\\" \\"$SRCROOT/../../${SHELL_ASSETS}\\" \\"$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH\\"`);
    // after the resources, so the app is there, and among the phases that end before it is signed
    const phases = /504EC3031FED79650016851F \/\* App \*\/ = \{[^}]*buildPhases = \(([^)]*)\)/.exec(project)?.[1] ?? "";
    expect(phases.indexOf("/* Check the hosted origin */")).toBeLessThan(phases.indexOf("/* Sources */"));
    expect(phases.indexOf("/* Resources */")).toBeGreaterThan(-1);
    expect(phases.indexOf("/* Resources */")).toBeLessThan(phases.indexOf("/* Carry the shell */"));
    // no reference to the folder itself: a hosted build has none, and Xcode fails on a folder that is not there
    expect(project).not.toContain("lastKnownFileType = folder; path = \"bundled-shell\"");
  });

  it("puts the packed shell into a bundled iOS app, its two pages under names no host answers as a page, and takes a stale one out of a hosted one", () => withTempDir("app-shell-carry-", (dir) => {
    const carry = (shell: string, action = "build") => spawnSync("sh", [join(app, "ios/carry-shell.sh"), shell, join(dir, "bundled-shell"), join(dir, "App.app"), action], { encoding: "utf8" });
    const inApp = (file: string) => join(dir, "App.app/bundled-shell", file);
    carryShell(join(dir, "bundled-shell"));
    mkdirSync(join(dir, "App.app"));
    expect(carry("bundled").status).toBe(0);
    // the names ShellRoute.pageFile and renderFile read (apps/mobile/ios/OvisHomeCore/Sources/OvisHomeCore/Shell.swift)
    const route = readFileSync(join(app, "ios/OvisHomeCore/Sources/OvisHomeCore/Shell.swift"), "utf8");
    expect(route).toContain('public static let documentExtension = "shellpage"');
    expect(readFileSync(inApp("shell/index.shellpage"), "utf8")).toContain('<meta name="ovis-shell"');
    expect(readFileSync(inApp("shell/render.shellpage"), "utf8")).toBe("<!doctype html>");
    expect(existsSync(inApp("shell/index.html"))).toBe(false);
    expect(existsSync(inApp("shell/render.html"))).toBe(false);
    expect(readFileSync(inApp("shell/assets/index-0123456789.js"), "utf8")).toBe("export {};");
    expect(existsSync(inApp("shell-policy.json"))).toBe(true);
    // what the build packed is left as it was, for the Android build
    expect(existsSync(join(dir, "bundled-shell/shell/render.html"))).toBe(true);
    // a second build replaces the copy instead of nesting it or keeping a file the new shell lacks
    rmSync(join(dir, "bundled-shell/shell/assets/index-abcdefghij.css"));
    expect(carry("bundled").status).toBe(0);
    expect(existsSync(inApp("shell/assets/index-abcdefghij.css"))).toBe(false);
    expect(existsSync(inApp("bundled-shell"))).toBe(false);
    // while Xcode indexes it runs this phase too, beside a build of the same products folder: nothing is touched then
    writeFileSync(inApp("left-by-the-build"), "");
    expect(carry("bundled", "indexbuild").status).toBe(0);
    expect(existsSync(inApp("left-by-the-build"))).toBe(true);
    expect(carry("hosted", "indexbuild").status).toBe(0);
    expect(existsSync(inApp("shell/index.shellpage"))).toBe(true);
    const project = readFileSync(join(app, "ios/App/App.xcodeproj/project.pbxproj"), "utf8");
    expect(project).toContain('\\"$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH\\" \\"$ACTION\\"');
    // a page the app has no route for fails the build, where it would otherwise sit under the app's own host as a page
    writeFileSync(join(dir, "bundled-shell/shell/other.html"), "<!doctype html>");
    const other = carry("bundled");
    expect(other.status).toBe(1);
    expect(other.stdout).toContain("holds a page the app does not know how to answer");
    rmSync(join(dir, "bundled-shell/shell/other.html"));
    // a hosted build of the same build folder carries none
    expect(carry("hosted").status).toBe(0);
    expect(existsSync(inApp(""))).toBe(false);
    // and a bundled build with nothing to carry fails where the copy is made
    rmSync(join(dir, "bundled-shell"), { recursive: true });
    const none = carry("bundled");
    expect(none.status).toBe(1);
    expect(none.stdout).toContain("error: could not copy");
  }));

  it("ends the iOS checks script with a failure when a test, a compile or a check fails, and says passed only when all did", () => {
    // stand-ins for swift and swiftc, each failing when told to: the script itself is what is under test
    const dir = mkdtempSync(join(tmpdir(), "ios-checks-"));
    try {
      writeFileSync(join(dir, "swift"), '#!/bin/sh\ncase "$*" in *"$FAIL_PACKAGE"*) [ -n "$FAIL_PACKAGE" ] && { echo "XCTAssertEqual failed"; exit 1; };; esac\necho "\t Executed 3 tests, with 0 failures (0 unexpected) in 0.001 (0.002) seconds"\n', { mode: 0o755 });
      writeFileSync(join(dir, "swiftc"), `#!/bin/sh
for last; do :; done
case "$last" in */"$FAIL_COMPILE") echo "error: cannot find 'x' in scope"; exit 1;; esac
if [ "$(basename "$last")" = "$FAIL_RUN" ]; then printf '#!/bin/sh\\necho "FAIL one check"\\nexit 1\\n' > "$last"; else printf '#!/bin/sh\\necho "all passed"\\n' > "$last"; fi
chmod +x "$last"
`, { mode: 0o755 });
      const run = (env: Record<string, string> = {}) => spawnSync("sh", [join(app, "ios/check.sh")], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env["PATH"] ?? ""}`, FAIL_PACKAGE: "", FAIL_COMPILE: "", FAIL_RUN: "", ...env } });
      const passed = run();
      expect(passed.stdout).toContain("the iOS app's checks passed");
      expect(passed.stdout.split("Executed 3 tests").length - 1).toBe(3);
      expect(passed.status).toBe(0);
      for (const [env, says] of [
        [{ FAIL_PACKAGE: "OvisHomeCore" }, "error: OvisHomeCore's tests failed"],
        [{ FAIL_PACKAGE: "OvisPushCore" }, "error: OvisPushCore's tests failed"],
        // a compile that fails: in front of `&&` it would be passed over, and the script would go on to say passed
        [{ FAIL_COMPILE: "scope" }, "error: compiling the ScopePath check failed"],
        [{ FAIL_COMPILE: "watch" }, "error: compiling the OpeningWatch check failed"],
        // a check that runs and fails: in front of a pipe its failure would be the pipe's last command's success
        [{ FAIL_RUN: "scope" }, "error: the ScopePath check failed"],
        [{ FAIL_RUN: "watch" }, "error: the OpeningWatch check failed"],
      ] as const) {
        const failed = run(env);
        expect(failed.stdout).toContain(says);
        expect(failed.stdout).not.toContain("the iOS app's checks passed");
        expect(failed.status).toBe(1);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("says on the app's own page that the app's own screens did not open, where that and not the internet is why", () => {
    const script = readFileSync(join(app, "web/connect.js"), "utf8");
    expect(script).toContain('const stuck = state.stuck === true;');
    expect(script).toContain('t("Ovis\'s own screens did not open here", "Ovis 화면이 열리지 않았어요")');
    // and offers no Try again for a copy the app will not serve
    expect(script).toContain('document.getElementById("try-home").hidden = stuck && !fallback;');
    expect(readFileSync(join(app, "ios/App/App/HerdrShellPlugin.swift"), "utf8")).toContain('"stuck": PCStore.shellStuck');
  });

  it("writes it where the Android and iOS builds read it, and removes it for a build without one", () => withTempDir("hosted-origin-", (dir) => {
    mkdirSync(join(dir, "android/app"), { recursive: true });
    mkdirSync(join(dir, "ios"), { recursive: true });
    writeNativeOrigin(dir, preview);
    expect(readFileSync(join(dir, "android/app/hosted-origin.properties"), "utf8")).toBe(`appOrigin=${preview}\n`);
    expect(readFileSync(join(dir, "ios/hosted-origin.generated.xcconfig"), "utf8")).toBe("OVIS_APP_ORIGIN = https:/$()/relay-0510.ovis-app.pages.dev\n");
    writeNativeOrigin(dir, null);
    expect(existsSync(join(dir, "android/app/hosted-origin.properties"))).toBe(false);
    expect(existsSync(join(dir, "ios/hosted-origin.generated.xcconfig"))).toBe(false);
  }));

  it("takes OVIS_APP_HOME as the first screen: the hosted one unless it says bundled, or the build has no account", () => {
    expect(appHome(undefined, true)).toBe("hosted");
    expect(appHome("", true)).toBe("hosted");
    expect(appHome("hosted", true)).toBe("hosted");
    expect(appHome("bundled", true)).toBe("bundled");
    // OVIS_APP_ACCOUNT=0: no account, so no hosted screen to open first, unless the build asks for it by name
    expect(appHome(undefined, false)).toBe("bundled");
    expect(appHome("hosted", false)).toBe("hosted");
    for (const text of ["Bundled", "local", "0", "true"]) expect(() => appHome(text, true)).toThrow("OVIS_APP_HOME must be hosted or bundled");
  });

  it("writes the first screen beside the origin, and nothing for a build that takes both defaults", () => withTempDir("hosted-home-", (dir) => {
    mkdirSync(join(dir, "android/app"), { recursive: true });
    mkdirSync(join(dir, "ios"), { recursive: true });
    writeNativeOrigin(dir, preview, "bundled");
    expect(readFileSync(join(dir, "android/app/hosted-origin.properties"), "utf8")).toBe(`appOrigin=${preview}\nappHome=bundled\n`);
    expect(readFileSync(join(dir, "ios/hosted-origin.generated.xcconfig"), "utf8")).toBe("OVIS_APP_ORIGIN = https:/$()/relay-0510.ovis-app.pages.dev\nOVIS_APP_HOME = bundled\n");
    writeNativeOrigin(dir, null, "bundled");
    expect(readFileSync(join(dir, "android/app/hosted-origin.properties"), "utf8")).toBe("appHome=bundled\n");
    expect(readFileSync(join(dir, "ios/hosted-origin.generated.xcconfig"), "utf8")).toBe("OVIS_APP_HOME = bundled\n");
    writeNativeOrigin(dir, preview, "hosted");
    expect(readFileSync(join(dir, "android/app/hosted-origin.properties"), "utf8")).toBe(`appOrigin=${preview}\n`);
    writeNativeOrigin(dir, null, "hosted");
    expect(existsSync(join(dir, "android/app/hosted-origin.properties"))).toBe(false);
    expect(existsSync(join(dir, "ios/hosted-origin.generated.xcconfig"))).toBe(false);
  }));

  it("is the hosted screen in the native builds unless the build says bundled", () => {
    const gradle = readFileSync(join(app, "android/app/build.gradle"), "utf8");
    expect(gradle).toContain('getProperty("appHome", "hosted") != "bundled"');
    expect(gradle).toContain('buildConfigField "boolean", "HOME_HOSTED", "${homeHosted}"');
    const xcconfig = readFileSync(join(app, "ios/hosted-origin.xcconfig"), "utf8");
    expect(xcconfig).toMatch(/^OVIS_APP_HOME = hosted\n#include\? "hosted-origin\.generated\.xcconfig"/m);
    expect(readFileSync(join(app, "ios/App/App/Info.plist"), "utf8")).toMatch(/<key>OvisAppHome<\/key>\s*<string>\$\(OVIS_APP_HOME\)<\/string>/);
  });

  it("is what the native builds read, each with the pages' own default", () => {
    expect(APP_ORIGIN).toBe("https://app.ovis.sh");
    const gradle = readFileSync(join(app, "android/app/build.gradle"), "utf8");
    expect(gradle).toContain('file("hosted-origin.properties")');
    expect(gradle).toContain('getProperty("appOrigin", "https://app.ovis.sh")');
    const xcconfig = readFileSync(join(app, "ios/hosted-origin.xcconfig"), "utf8");
    expect(xcconfig).toContain("OVIS_APP_ORIGIN = https:/$()/app.ovis.sh\n");
    expect(xcconfig).toContain("\n#include? \"hosted-origin.generated.xcconfig\"");
    expect(readFileSync(join(app, "ios/App/App/Info.plist"), "utf8")).toMatch(/<key>OvisAppOrigin<\/key>\s*<string>\$\(OVIS_APP_ORIGIN\)<\/string>/);
    // the App target's Debug and Release configurations both build on it
    const project = readFileSync(join(app, "ios/App/App.xcodeproj/project.pbxproj"), "utf8");
    const reference = /(\w+) \/\* hosted-origin\.xcconfig \*\/ = \{isa = PBXFileReference;[^}]*path = \.\.\/hosted-origin\.xcconfig;/.exec(project)?.[1];
    expect(reference).toBeDefined();
    expect(project.split(`baseConfigurationReference = ${reference} /* hosted-origin.xcconfig */;`).length - 1).toBe(2);
    // and packaging checks the copied pages against it: the App target's build phase, Android's merge of assets
    const phase = /(\w+) \/\* Check the hosted origin \*\/ = \{\s*isa = PBXShellScriptBuildPhase;[^}]*check-hosted-origin\.sh/.exec(project)?.[1];
    expect(phase).toBeDefined();
    expect(/504EC3031FED79650016851F \/\* App \*\/ = \{[^}]*buildPhases = \(([^)]*)\)/.exec(project)?.[1]).toContain(`${phase} /* Check the hosted origin */`);
    expect(gradle).toContain('file("src/main/assets/public/shell.js")');
    // both checks take the first screen too: the pages say which one they were built for (APP_HOME in shell.js)
    expect(APP_HOME).toBe("hosted");
    expect(gradle).toContain("export const APP_HOME = ");
    expect(project).toContain('check-hosted-origin.sh\\" \\"$SRCROOT/App/public/shell.js\\" \\"$OVIS_APP_ORIGIN\\" \\"$OVIS_APP_HOME\\"');
  });
});

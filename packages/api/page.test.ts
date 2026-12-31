import { afterAll, expect, it, spyOn } from "bun:test";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { FILMS, PAGE_HOST, pageHeaders } from "../wire/page.ts";
import { Files, Refused } from "./files.ts";
import { createNext } from "./index.ts";
import type { Runtime } from "./runtime.ts";

const root = realpathSync(mkdtempSync(join(os.tmpdir(), "page-"))), home = join(root, "home"), shop = join(home, "shop"), out = join(shop, "out"), own = join(root, "ovis");
const at = spyOn(os, "homedir").mockReturnValue(home);
afterAll(() => { at.mockRestore(); rmSync(root, { recursive: true, force: true }); });

function put(path: string, text: string | Uint8Array): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  return path;
}
const files = new Files([own]), next = createNext({ running: async () => ({ folder: shop }) } as unknown as Runtime, own);
const drawn = async (html: string): Promise<string> => (await files.page(put(join(out, "report.html"), html), shop)).text();
const data = (type: string, text: string): string => `data:${type};base64,${Buffer.from(text).toString("base64")}`;

it("puts the pictures, styles, scripts and films of the page's own folder into it", async () => {
  for (const [name, text] of [["chart.png", "png"], ["img/한 장.png", "han"], ["look.css", "h1{}"], ["draw.js", "1"], ["take.mp4", "film"], ["say.mp3", "sound"]] as const) put(join(out, name), text);
  const png = data("image/png", "png");
  expect(await drawn(`<img src="chart.png" srcset="big.png 2x" alt="a"><img src="./img/%ED%95%9C%20장.png?v=1#x"><link rel="Stylesheet" media="print" href="look.css"><script defer src="draw.js"></script><video src="take.mp4" poster="chart.png"></video><audio><source src="say.mp3"></audio>`))
    .toBe(`<img src="${png}" alt="a"><img src="${data("image/png", "han")}"><link rel="Stylesheet" media="print" href="${data("text/css", "h1{}")}"><script defer src="${data("text/javascript", "1")}"></script><video src="${data("video/mp4", "film")}" poster="${png}"></video><audio><source src="${data("audio/mpeg", "sound")}"></audio>`);
});

it("puts in nothing from elsewhere on this PC, whatever a page calls it and wherever a link leads", async () => {
  const secret = "s3cret", key = put(join(home, ".ssh/id"), secret);
  put(join(shop, "above.png"), secret);
  put(join(out, ".hidden/a.png"), secret);
  put(join(out, ".a.png"), secret);
  put(join(out, "notes.txt"), secret);
  put(join(out, ".env.js"), secret);
  put(join(own, "a.png"), secret);
  symlinkSync(join(shop, "above.png"), join(out, "leads.png"));
  symlinkSync(shop, join(out, "folder"));
  symlinkSync(join(out, ".a.png"), join(out, "unhidden.png"));
  linkSync(key, join(out, "second.png"));
  const names = ["../above.png", "%2e%2e/above.png", "..%2fabove.png", "x/../../above.png", join(shop, "above.png"), `file://${join(shop, "above.png")}`, `//localhost${join(shop, "above.png")}`, "%2fetc/hostname", "..\\above.png",
    ".hidden/a.png", ".a.png", ".env.js", "notes.txt", "leads.png", "folder/above.png", "unhidden.png", "second.png", join(own, "a.png"), "~/.ssh/id", "../../.ssh/id", "", "#", "?", ".", "gone.png", "%", "%00.png", "https://away.example/a.png", "/v1/files?path=/etc/hostname"];
  const tags = (name: string): string => `<img src="${name}"><script src="${name}"></script><link rel="stylesheet" href="${name}"><video src="${name}" poster="${name}"></video><source src="${name}">`, html = names.map(tags).join("\n");
  expect(await drawn(html)).toBe(html);
});

it("puts each kind of file only where that kind belongs", async () => {
  put(join(out, "code.js"), "const key = 1");
  put(join(out, "pic.svg"), "<svg/>");
  const html = '<img src="code.js"><link rel="stylesheet" href="code.js"><video src="pic.svg" poster="code.js"></video><script src="pic.svg"></script><link rel="icon" href="pic.svg"><iframe src="pic.svg"></iframe>';
  expect(await drawn(html)).toBe(html);
});

it("gives a page no more than 8 MB of one file and 32 MB of all, and one that it names again and again not without end", async () => {
  put(join(out, "over.png"), new Uint8Array(8 * 1024 * 1024 + 1));
  for (let i = 0; i < 5; i++) put(join(out, `large${i}.png`), new Uint8Array(8 * 1024 * 1024));
  put(join(out, "last.png"), "png");
  const got = await drawn(["over", "large0", "large1", "large2", "large3", "large4", "last"].map((name) => `<img src="${name}.png">`).join(""));
  expect(got.match(/src="[^"]{0,10}/g)).toEqual(['src="over.png', 'src="data:image', 'src="data:image', 'src="data:image', 'src="data:image', 'src="large4.png', 'src="last.png']);
  expect((await drawn('<img src="large0.png">'.repeat(1_000))).match(/src="data:/g)).toHaveLength(4);
  await expect(files.page(put(join(out, "long.html"), "x".repeat(8 * 1024 * 1024 + 1)), shop)).rejects.toBeInstanceOf(Refused);
// some 100 MB go through it, which takes a busy machine a while
}, 30_000);

it("draws a page all the same where nobody says from where its films play", async () => {
  put(join(out, "long.mp4"), new Uint8Array(8 * 1024 * 1024 + 1));
  const path = put(join(out, "report.html"), '<video src="long.mp4"></video>'), busy = { at: "http://pc/", of: async () => { throw new Error("Every thread is busy"); }, plays: () => false };
  for (const films of [null, busy]) expect(await (await files.page(path, shop, null, films)).text()).toBe('<video src="long.mp4"></video>');
});

it("has a link that leads out of the page open nothing in its place, and one to a heading lead there", async () => {
  expect(await drawn('<a href="#two">2</a><a href="https://away.example" target="_top">out</a><a href="other.html">other</a><a name="x">x</a>'))
    .toBe('<a href="#two">2</a><a href="https://away.example" target="_blank">out</a><a href="other.html" target="_blank">other</a><a name="x">x</a>');
});

it("tells nobody outside that a page was opened, as a link that a browser follows ahead of time would", async () => {
  expect(await drawn('<link rel="preconnect" href="https://away.example" crossorigin><LINK HREF="//away.example" REL="DNS-Prefetch"><link rel="pre&#99;onnect" href="https://away.example"><link rel="icon preconnect" href="https://away.example"><link rel="canonical" href="https://away.example/a">'))
    .toBe('<link rel="preconnect" crossorigin><LINK REL="DNS-Prefetch"><link rel="pre&#99;onnect"><link rel="icon preconnect"><link rel="canonical" href="https://away.example/a">');
});

it("shows the picture itself where a sharper or darker one is named beside it", async () => {
  expect(await drawn('<picture><source srcset="dark.png" media="(prefers-color-scheme: dark)"><source srcset="data:image/gif;base64,AA"><img src="chart.png"></picture>'))
    .toBe(`<picture><source media="(prefers-color-scheme: dark)"><source srcset="data:image/gif;base64,AA"><img src="${data("image/png", "png")}"></picture>`);
});

it("reads an old Korean page by its letters, and refuses what a person may not open", async () => {
  expect(await (await files.page(put(join(out, "old.html"), new Uint8Array([0x3c, 0x70, 0x3e, 0xb0, 0xa1, 0xb3, 0xaa])), shop)).text()).toBe("<p>가나");
  symlinkSync(join(home, ".ssh/id"), join(out, "key.html"));
  for (const path of ["out/key.html", "~/.ssh/id", "out/second.png"]) await expect(files.page(path, shop)).rejects.toBeInstanceOf(Refused);
});

it("answers a page as a text that runs nowhere by itself, only to Ovis, and not again while it is the same", async () => {
  put(join(out, "report.html"), '<script>1</script><img src="chart.png">');
  const ask = (headers: Record<string, string> = {}) => next.fetch(new Request("http://pc/v1/files?pane=pay&path=out/report.html&page", { headers }));
  const first = (await ask())!, tag = first.headers.get("etag")!;
  expect([first.status, first.headers.get("content-type"), first.headers.get("content-security-policy")!.split(";")[0], first.headers.get("x-content-type-options"), first.headers.get("cross-origin-resource-policy")]).toEqual([200, "text/plain; charset=utf-8", "sandbox", "nosniff", "same-origin"]);
  expect((await ask({ "if-none-match": `W/${tag}` }))!.status).toBe(304);
  expect((await ask({ "sec-fetch-site": "cross-site" }))!.status).toBe(403);
  // what stands beside it is a part of what somebody sees
  put(join(out, "chart.png"), "another");
  expect((await ask({ "if-none-match": tag }))!.status).toBe(200);
});

it("hands out the document a page is drawn in under a policy that lets it ask nobody for anything", async () => {
  const answer = (await next.fetch(new Request("http://pc/v1/page")))!, policy = answer.headers.get("content-security-policy")!;
  // Chrome opens a connection for a hint such as `<link rel=prerender>`, which no policy covers, unless it is told of none
  expect([await answer.text(), policy, answer.headers.get("connection-allowlist")]).toEqual([PAGE_HOST, pageHeaders(null)["content-security-policy"], "()"]);
  // and the document says it itself too, but for what only a header can say
  expect(PAGE_HOST).toContain(JSON.stringify(policy.split("; ").slice(1, -1).join("; ")));
  expect(policy.split("; ")).toEqual(expect.arrayContaining(["sandbox allow-scripts", "default-src 'none'", "script-src 'unsafe-inline' 'unsafe-eval'", "worker-src 'none'", "form-action 'none'", "frame-ancestors 'self'"]));
  // Safari checks no import and no preload where it has the last of these
  expect(policy).not.toMatch(/connect-src|frame-src|child-src|https?:|'self'(?!$)|allow-(?!scripts)|strict-dynamic/);
});

it("lets a page ask for its films alone where this PC has them, and for nothing where no policy could name that place", async () => {
  const at = `https://pc.tail1.ts.net:8443${FILMS}`, none = pageHeaders(null), those = async (films: string): Promise<(string | null)[]> => { const { headers } = (await next.fetch(new Request("http://pc/v1/page"), undefined, null, true, true, { films: { at: films, of: async () => ({ films: [], keep: () => "" }), plays: () => false } }))!; return ["content-security-policy", "connection-allowlist"].map((name) => headers.get(name)); };
  expect(await those(at)).toEqual([none["content-security-policy"].replace("media-src ", `media-src ${at} `), `("${at}*")`]);
  for (const other of [`http://[::1]:7317${FILMS}`, `http://a b/${FILMS}`, `http://pc; script-src *${FILMS}`, "https://away.example", `http://pc"${FILMS}`]) expect(await those(other)).toEqual(Object.values(none));
});

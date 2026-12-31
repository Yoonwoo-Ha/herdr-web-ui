import { availableParallelism } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { type Browser, chromium, type Page, webkit } from "playwright-core";
import { lacksAway } from "./ahead.ts";
import { waysOf } from "./all.ts";
import { recorded, records } from "./record.ts";
import { type ScriptedPc, serve } from "./server.ts";
import { shop } from "./shop.ts";
import type { Ways } from "./ways.ts";

/**
 * `bun apps/web/ways/run.ts [word…]`: every way of ways.ts whose name has the words, on Chromium and WebKit at the size of a
 * phone, against the built client (`bun run build`) and scripted PCs. OVIS_WAYS_BROWSER names one of the two browsers,
 * OVIS_WAYS_PART such as 1/2 one of so many parts of them.
 */
export interface Way {
  page: Page;
  /** The PC the page comes from; `pcs` has the others. */
  pc: ScriptedPc;
  pcs: Map<string, ScriptedPc>;
  open: (path?: string) => Promise<void>;
}

const DIST = join(import.meta.dirname, "../../../dist");
/** For one that hangs: each step has its own end (below), and on a busy machine the longest way takes half of this. */
const LIMIT_MS = 45_000;
/** What WebKit reports though the page did nothing wrong: a request that a reload ended, and heights that settle a frame later. */
const NOISE = /access control checks|ResizeObserver loop/;
/** WebKit alone says this of a page that is left while it asks its cache for something, also where the page has caught that. */
const LEFT = "Cache API operation failed: Context is stopped";
/**
 * So many bytes (gzip) may come before the page shows anything: the page, what it starts with, and its style. What only
 * some screens need is fetched later (apps/web/client/later.ts). 199,630 on 31 December 2026, and the limit is
 * that plus 10%, rounded down. It is there to catch a library that slipped in, not to weigh each line.
 */
const FIRST_LOAD_MOST = 219_500;
async function firstLoad(): Promise<number> {
  const page = await Bun.file(join(DIST, "next/index.html")).text();
  const sizes = (links: RegExp): Promise<number[]> => Promise.all([...page.matchAll(links)].map(async ([, path]) => gzipSync(await Bun.file(join(DIST, path!)).bytes()).length));
  // a page fetches the words of one language
  const files = await sizes(/<(?:script|link rel="(?:stylesheet|modulepreload)")[^>]*(?:src|href)="([^"]+)"/g), words = Math.max(...await sizes(/<link rel="words"[^>]*href="([^"]+)"/g));
  return [...files, words].reduce((sum, size) => sum + size, gzipSync(page).length);
}
/** What a page that is opened without its PC would lack (ahead.ts). */
async function lacks(): Promise<string[]> {
  const assets = join(DIST, "next/assets"), names = [...new Bun.Glob("*").scanSync(assets)];
  const files = new Map(await Promise.all(names.map(async (name) => [name, name.endsWith(".js") ? await Bun.file(join(assets, name)).text() : ""] as const)));
  return lacksAway({ html: await Bun.file(join(DIST, "next/index.html")).text(), worker: await Bun.file(join(import.meta.dirname, "../client/sw.js")).text(), files });
}
const words = process.argv.slice(2), only = process.env["OVIS_WAYS_BROWSER"];
if (!["chromium", "webkit", undefined].includes(only)) throw new Error("OVIS_WAYS_BROWSER is chromium, webkit, or both without it");
const browsers = ([["chromium", chromium], ["webkit", webkit]] as const).filter(([name]) => (only ?? name) === name)
  .map(([engine, type]) => ({ engine, type, queue: waysOf(engine, words, process.env["OVIS_WAYS_PART"]) }));
/** Of each engine; more than the processor has room for, and taps come late. */
const AT_ONCE = Math.min(6, Math.ceil(availableParallelism() / browsers.length));

/** The zone where it is about noon now. The sign of its name is the other way round: Etc/GMT-3 is three hours ahead. */
function noonZone(): string {
  const ahead = 12 - new Date().getUTCHours();
  return `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;
}

async function walk(browser: Browser, way: Ways[string]): Promise<void> {
  const pcs = shop(), server = serve(() => pcs, DIST);
  const { device } = way, touch = device?.touch !== 0;
  const context = await browser.newContext({ viewport: way.size ?? { width: 390, height: 844 }, hasTouch: touch, isMobile: touch, locale: "en-US", ...way.noon ? { timezoneId: noonZone() } : {}, ...device?.userAgent ? { userAgent: device.userAgent } : {} });
  if (device) await context.addInitScript(({ platform, touch }) => {
    Object.defineProperty(navigator, "platform", { get: () => platform });
    Object.defineProperty(navigator, "maxTouchPoints", { get: () => touch });
  }, device);
  // a browser writes down the first 250 of what a page loads and no more, and some ways see by that whether a part has come
  await context.addInitScript("performance.setResourceTimingBufferSize(2_000)");
  await records(context);
  const faults: string[] = [];
  try {
    const page = await context.newPage(), goto = page.goto.bind(page), reload = page.reload.bind(page);
    /**
     * What lay over a screen gives its place in the history back a moment after it has gone (apps/web/client/back.ts). Chromium calls
     * a page off that begins to load before that is done, or leaves it again; no person is so quick. What still lies there has its place.
     */
    const given = (): Promise<unknown> => page.evaluate("(async () => { for (let i = 0; i < 30 && history.state?.over; i++) await new Promise((done) => setTimeout(done, 10)); })()").catch(() => {});
    page.goto = async (...to) => { await given(); return goto(...to); };
    page.reload = async (...how) => { await given(); return reload(...how); };
    // a CI runner opens a dozen pages at once, and then a tap alone can take five seconds
    context.setDefaultTimeout(10_000);
    page.on("pageerror", (error) => { if (!NOISE.test(error.message) && !(browser.browserType().name() === "webkit" && String(error) === LEFT) && !way.noise?.test(error.message)) faults.push(String(error)); });
    const walked = way.walk({ page, pc: pcs.get("")!, pcs, open: async (path = "/pane/pay") => { await page.goto(server.url.origin + path); } });
    await Promise.race([walked, Bun.sleep(LIMIT_MS).then(() => { throw new Error(`Took more than ${LIMIT_MS / 1000} s`); })]);
    if (faults.length > 0) throw new Error(faults.join("\n"));
  } catch (error) {
    if (error instanceof Error) error.stack += `\n${await recorded(context.pages())}`;
    throw error;
  } finally {
    await context.close();
    await server.stop(true);
  }
}

let failed = 0, walked = 0;
const began = performance.now();
await Promise.all(browsers.map(async ({ engine, type, queue }) => {
  // WebKit on Linux paints with the graphics card. Where there is none it makes each shader first, and the first pages of a new browser drew nothing for ten seconds
  const browser = await type.launch(engine === "webkit" ? { env: { ...process.env, WEBKIT_SKIA_ENABLE_CPU_RENDERING: "1" } } : process.env["CHROME_PATH"] ? { executablePath: process.env["CHROME_PATH"] } : {});
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { name, way } = next, start = performance.now();
      const fault = await walk(browser, way).then(() => null, (error: unknown) => error instanceof Error ? error : new Error(JSON.stringify(error)));
      walked += 1;
      if (fault) failed += 1;
      console.log(`${fault ? "FAIL" : "ok  "} ${engine.padEnd(8)} ${name} (${((performance.now() - start) / 1000).toFixed(1)} s)${fault ? `\n${fault.stack}` : ""}`);
    }
  }));
  await browser.close();
}));
const loads = await firstLoad();
if (loads > FIRST_LOAD_MOST) failed += 1;
console.log(`${loads > FIRST_LOAD_MOST ? "FAIL" : "ok  "} the first load is ${loads} bytes, at most ${FIRST_LOAD_MOST}`);
const missing = await lacks();
if (missing.length > 0) failed += 1;
console.log(missing.length > 0 ? `FAIL without its PC a page lacks:\n${missing.map((line) => `  ${line}`).join("\n")}` : "ok   without its PC a page has all it needs");
console.log(`${walked} walked, ${failed} failed, ${((performance.now() - began) / 1000).toFixed(1)} s`);
process.exit(failed > 0 || walked === 0 ? 1 : 0);

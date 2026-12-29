import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HOME, fail, files, lineOf, read, repo, stripComments, under, within } from "./source-scan.ts";

// The top-level folders by role (scripts/ratchets/roots.json), so a move of one changes roots.json and nothing here.
const { web, shared, scripts } = HOME;
const notTests = (list: readonly string[]): string[] => list.filter((name) => !/\.test\./.test(name) && !name.includes("/node_modules/"));

/**
 * The icon files a browser and the service worker cache, their `?v=` query and the CACHE_NAME they last shipped with. A
 * browser and sw.js keep an icon by its URL, so changed icons reach an installed app only under a new query and a new cache.
 * When they change: give every icon URL a new query and sw.js a new CACHE_NAME, and add an entry here. Keep the old entries:
 * a query or a cache name is never reused. CACHE_NAME may move on its own without an entry.
 */
const ICON_VERSIONS: Record<string, { sha256: string; cacheName: string }> = {
  ram1: { sha256: "ed82342db3ec3ed2151ddd2d0d77805233e9251758e29972b4f09aa95602041e", cacheName: "herdr-web-ui-v4-ram" },
  sheep1: { sha256: "cda4de69ca5e795f995a0abfb7a52fb3036785f39448aeba002d9171c8bbb2b7", cacheName: "ovis-v4-sheep" },
  mono1: { sha256: "23f995808728206fe4fee366d94dc2c2c6439884e37d3c543b3923ad4a66e375", cacheName: "ovis-v5-mono" },
  sheep2: { sha256: "0bd55de93a15ce6a434129a61e37db15b82f4a0656645db74c5c9652d822aed1", cacheName: "ovis-v6-sheep" },
};
const CURRENT_ICONS = "sheep2", PUBLIC = "apps/web/public";

describe("icon cache", () => {
  const worker = `${PUBLIC}/sw.js`, pages = files("apps/web/client/*.html");
  const icons = ["favicon.ico", "favicon.png", "apple-touch-icon.png", ...readdirSync(join(repo, PUBLIC, "icons")).filter((name) => /^[^.].*\.(?:png|ico|svg|webp)$/.test(name)).map((name) => `icons/${name}`)].sort();
  const queries = [...pages, `${PUBLIC}/manifest.webmanifest`, worker, ...notTests(files("apps/web/client/**/*.{ts,tsx,js}")), ...notTests(under([web], "**/*.ts"))].flatMap((file) =>
    [...read(file).matchAll(/["'](\/[\w./-]+\.(?:png|ico|svg|webp))(?:\?v=([^"'&]*))?["']/g)]
      .filter(([, url, query]) => icons.includes(url!.slice(1)) && !(file === worker && query === undefined))
      .map(([, url, query]) => ({ file, url: url!, query: query ?? "" })));

  it("gives every icon URL the same ?v= query, the current one", () => {
    for (const page of pages) expect([page, queries.filter((entry) => entry.file === page).length]).toEqual([page, 3]);
    expect(queries.some((entry) => entry.file === "apps/web/client/sw.js")).toBe(true);
    fail(queries.filter((entry) => entry.query !== CURRENT_ICONS).map((entry) => `${entry.file}: ${entry.url}${entry.query ? `?v=${entry.query}` : " (no ?v=)"}`),
      `Every icon URL carries ?v=${CURRENT_ICONS} (CURRENT_ICONS in ${scripts}/client.conventions.test.ts). Bump them all together.`);
  });

  it("moves the query and CACHE_NAME when the icon files change", () => {
    const current = ICON_VERSIONS[CURRENT_ICONS]!, cacheName = /const CACHE_NAME = "([^"]+)"/.exec(read(worker))?.[1], hasher = new Bun.CryptoHasher("sha256");
    // by the names they had as the entries above were written
    for (const file of icons.map((name) => `public/${name}`).sort()) hasher.update(`${file}\0`).update(readFileSync(join(repo, "apps/web", file))).update("\0");
    expect(hasher.digest("hex"), `The icon files changed, but ?v=${CURRENT_ICONS} still names the old ones: pick a new query for every icon URL and a new CACHE_NAME in ${worker}, and add an entry to ICON_VERSIONS.`).toBe(current.sha256);
    const older = Object.entries(ICON_VERSIONS).filter(([query]) => query !== CURRENT_ICONS);
    fail(older.filter(([, entry]) => [cacheName, current.cacheName].includes(entry.cacheName)).map(([query, entry]) => `${entry.cacheName} is the cache of the icons under ?v=${query}`),
      `New icons need a new CACHE_NAME in ${worker}: an installed app keeps serving the old icons out of the old cache.`);
  });
});

describe("what a browser can read", () => {
  // Safari before 16.4 cannot parse a lookbehind, and one in any module stops the whole app from loading there (#2534); the build does not rewrite regular expressions.
  it("holds no lookbehind in the client's code", () => {
    const code = [...under([web], "**/*.{ts,tsx}"), ...under([shared], "**/*.ts"), ...files("apps/web/client/**/*.{ts,tsx}"), ...files("packages/wire/**/*.ts")];
    // read as written: comment stripping takes a `/*` in a regex class for a comment and hides what follows
    fail(notTests(code).flatMap((file) => { const source = read(file); return [...source.matchAll(/\(\?<[=!]/g)].map((match) => `${file}:${lineOf(source, match.index)}`); }),
      `No lookbehind ((?<= or (?<!) in the client: match the character before with the pattern, or check it in code (${shared}/lookbehind.ts).`);
  });

  // A browser reads a field's pattern with the `v` flag and checks nothing at all where it cannot. With that flag a `-` that stands for itself in a class needs its backslash.
  it("is the pattern that a field asks for", () => {
    fail(notTests(files("apps/web/client/**/*.tsx")).flatMap((file) => {
      const source = read(file);
      return [...source.matchAll(/\bpattern="([^"]*)"/g)].flatMap((match) => { try { new RegExp(`^(?:${match[1]!})$`, "v"); return []; } catch { return [`${file}:${lineOf(source, match.index)} ${match[1]!}`]; } });
    }), "No browser reads this pattern, so the field takes anything: write it for the `v` flag.");
  });
});

describe("opening outside the app", () => {
  // the one way out for the bridge, which knows the phone apps
  const OWNER = within(web, "lib/externalLink.ts"), RAW = /["'\x60]_blank["'\x60]|\bwindow\s*\.\s*open\s*(?:\?\.\s*)?\(/gi;

  it(`goes through ${OWNER}, never a raw new tab or window.open`, () => {
    fail(notTests(under([web], "**/*.{ts,tsx}")).filter((name) => name !== OWNER).flatMap((file) => { const code = stripComments(read(file)); return [...code.matchAll(RAW)].map((match) => `${file}:${lineOf(code, match.index)}: ${match[0]}`); }),
      `An address opened from code goes to openExternal(url, kind), or reserveTab() for a sign-in, from ${OWNER}.`);
    const found = (code: string): number => [...stripComments(code).matchAll(RAW)].length;
    expect([found('<a href={url} target="_blank">'), found('// opens a tab (`target="_blank"`) with window.open(')]).toEqual([1, 0]);
  });
});

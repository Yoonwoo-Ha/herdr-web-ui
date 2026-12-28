import { readdirSync, readFileSync } from "node:fs";

const CHUNK = /url\("\.\/([\w-]+)\.woff2"\)/g;

/** Reuse the demo's hashed Ovis Sans files for the app's own pages. */
export function pretendardCss(source: string, demo: string): string {
  const assets = readdirSync(demo);
  const css = readFileSync(source, "utf8");
  if (!css.match(CHUNK)) throw new Error("No font files in " + source);
  return css.replace(CHUNK, (_, chunk: string) => {
    const file = assets.find((name) => name.startsWith(`${chunk}-`) && name.endsWith(".woff2") && /^[^.]+$/.test(name.slice(chunk.length + 1, -".woff2".length)));
    if (file === undefined) throw new Error(`the demo carries no ${chunk}.woff2 for the app's own pages (apps/mobile/scripts/pretendard.ts)`);
    return `url(./demo/${file})`;
  });
}

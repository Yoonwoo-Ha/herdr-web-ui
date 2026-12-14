import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, constants, gunzipSync } from "node:zlib";
import { build } from "vite";
import { compressedAssets } from "./compressed-assets.ts";
import { serviceWorkerBuild } from "./service-worker-build.ts";

test("a production build produces exact compressed JS/CSS sidecars and leaves the shell alone", async () => {
  const output = mkdtempSync(join(tmpdir(), "herdr-compressed-build-"));
  try {
    await build({
      root: join(import.meta.dir, "fixtures", "compressed-assets"),
      configFile: false,
      logLevel: "silent",
      plugins: [compressedAssets(), serviceWorkerBuild()],
      build: { outDir: output, emptyOutDir: true,
        rolldownOptions: { output: { entryFileNames: "assets/nested/[name]-[hash].js", chunkFileNames: "assets/nested/[name]-[hash].js", assetFileNames: "assets/nested/[name]-[hash][extname]" } },
      },
    });
    const assets = join(output, "assets");
    const names = readdirSync(assets, { recursive: true }).filter((name) => /\.(?:js|css)$/.test(name));
    expect(names.some((name) => name.endsWith(".js"))).toBe(true);
    expect(names.some((name) => name.endsWith(".css"))).toBe(true);
    for (const name of names) {
      const path = join(assets, name);
      expect(existsSync(`${path}.br`)).toBe(true);
      expect(existsSync(`${path}.gz`)).toBe(true);
      expect(brotliDecompressSync(readFileSync(`${path}.br`))).toEqual(readFileSync(path));
      expect(gunzipSync(readFileSync(`${path}.gz`))).toEqual(readFileSync(path));
    }
    const html = readFileSync(join(output, "index.html"), "utf8");
    const startup = new Set([...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="[^"]*?assets\/([^"]+)"/g)].flatMap((match) => match[1] === undefined ? [] : [match[1]]));
    expect([...startup].some((name) => name.endsWith(".js")) && [...startup].some((name) => name.endsWith(".css"))).toBe(true);
    const at = (quality: number, name: string) => brotliCompressSync(readFileSync(join(assets, name)), { params: { [constants.BROTLI_PARAM_QUALITY]: quality } });
    for (const name of names) {
      const best = startup.has(name);
      const quality = best ? 11 : 5;
      const actual = readFileSync(join(assets, `${name}.br`));
      expect(actual, `${name} at quality ${quality}`).toEqual(at(quality, name));
      expect(actual, `${name} must distinguish startup and lazy compression`).not.toEqual(at(best ? 5 : 11, name));
    }
    expect(names.some((name) => !startup.has(name) && name.endsWith(".js"))).toBe(true);
    expect(existsSync(join(output, "index.html.br"))).toBe(false);
    expect(existsSync(join(output, "index.html.gz"))).toBe(false);
    expect(existsSync(join(output, "sw.js.gz"))).toBe(false);
    expect(readFileSync(join(output, "sw.js"), "utf8")).toMatch(/^const BUILD = "[0-9a-f]{12}";$/m);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

test("OVIS_BUILD_COMPRESSION=fast gives the page's own files quality 5 too, every sidecar still exact", async () => {
  const output = mkdtempSync(join(tmpdir(), "herdr-compressed-fast-build-"));
  try {
    await build({
      root: join(import.meta.dir, "fixtures", "compressed-assets"),
      configFile: false,
      logLevel: "silent",
      plugins: [compressedAssets({ OVIS_BUILD_COMPRESSION: "fast" })],
      build: { outDir: output, emptyOutDir: true },
    });
    const assets = join(output, "assets");
    const names = readdirSync(assets, { recursive: true, encoding: "utf8" }).filter((name) => /\.(?:js|css)$/.test(name));
    const html = readFileSync(join(output, "index.html"), "utf8");
    const startup = names.filter((name) => html.includes(name));
    expect(startup.some((name) => name.endsWith(".js")) && startup.some((name) => name.endsWith(".css"))).toBe(true);
    for (const name of names) {
      const file = readFileSync(join(assets, name));
      const sidecar = readFileSync(join(assets, `${name}.br`));
      expect(sidecar, `${name} at quality 5`).toEqual(brotliCompressSync(file, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }));
      expect(brotliDecompressSync(sidecar)).toEqual(file);
      expect(gunzipSync(readFileSync(join(assets, `${name}.gz`)))).toEqual(file);
    }
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

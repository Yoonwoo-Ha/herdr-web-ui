import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Plugin } from "vite";

const brotli = promisify(brotliCompress), gz = promisify(gzip);
/**
 * OVIS_BUILD_COMPRESSION=fast, for a build that only tests read (the browser lane's): the files the page starts from
 * take quality 5 like the rest. Quality 11 on the entry chunk alone is half of a build's time. Every sidecar is still
 * written and still decodes to its file.
 */
export function compressedAssets(env: Record<string, string | undefined> = process.env): Plugin {
  const fast = env["OVIS_BUILD_COMPRESSION"] === "fast";
  return { name: "compressed-static-assets", async writeBundle(options, bundle) {
    if (!options.dir) return;
    const pages = Object.values(bundle).flatMap(asset => asset.type === "asset" && asset.fileName.endsWith(".html") ? [String(asset.source)] : []);
    const startup = (fileName: string): boolean => pages.some(html => html.includes(fileName));
    await Promise.all(Object.values(bundle).filter(asset => /\.(?:js|css|wasm)$/.test(asset.fileName)).map(async asset => {
      const source = asset.type === "chunk" ? asset.code : asset.source;
      const bytes = typeof source === "string" ? Buffer.from(source) : Buffer.from(source);
      const quality = startup(asset.fileName) && !fast ? 11 : 5;
      const [br, gzip] = await Promise.all([brotli(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: quality } }), gz(bytes, { level: 9 })]);
      const path = join(options.dir!, asset.fileName);
      await Promise.all([writeFile(`${path}.br`, br), writeFile(`${path}.gz`, gzip)]);
    }));
  } };
}

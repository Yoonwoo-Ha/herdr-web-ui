import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

import { PDFJS_WASM_DIR, PDFJS_WASM_FILES } from "../shared/pdfjs-assets.ts";

const wasmDir = join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "wasm");

/**
 * Copies pdf.js's image decoders into the build at PDFJS_WASM_DIR under their own names, which the
 * worker asks for (a hashed name would not be found), and serves them there from `bun run dev`.
 */
export function pdfjsAssets(): Plugin {
  return {
    name: "pdfjs-assets",
    generateBundle() {
      for (const name of PDFJS_WASM_FILES) this.emitFile({ type: "asset", fileName: `${PDFJS_WASM_DIR}/${name}`, source: readFileSync(join(wasmDir, name)) });
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const name = request.url?.split("?")[0]?.match(new RegExp(`/${PDFJS_WASM_DIR}/([^/]+)$`))?.[1];
        if (name === undefined || !(PDFJS_WASM_FILES as readonly string[]).includes(name)) { next(); return; }
        response.setHeader("content-type", name.endsWith(".wasm") ? "application/wasm" : "text/javascript");
        response.end(readFileSync(join(wasmDir, name)));
      });
    },
  };
}

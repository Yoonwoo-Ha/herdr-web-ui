import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, mergeConfig } from "vite";
import client from "../client/vite.config.ts";

const here = (name: string) => join(import.meta.dirname, name);

// In the document itself so a lost request cannot start the client with access to real drafts.
const memory = readFileSync(here("memory.js"), "utf8").replaceAll("\r\n", "\n");
const hash = createHash("sha256").update(memory).digest("base64");

export default mergeConfig(client, defineConfig({
  // The client preloads chunks by their paths relative to the page. Styles it reads as text
  // also resolve font URLs from there. Keep both beside the page, at either depth.
  base: "./", build: { assetsDir: "" },
  plugins: [{
    name: "demo", enforce: "pre",
    // Nothing observes or counts a press. Even the early script that chooses the theme sees only this visit.
    load: { filter: { id: /\/apps\/web\/client\/(?:used\.ts|count\.tsx)$/ }, handler: () =>
      "export const used = () => {}, usedAt = used, usedIn = used, pressed = used, wasShown = used, use = () => ({}), shows = use, awayAt = use, useWhose = use, viewed = () => [], isAwayIn = () => false, Whose = ({ children }) => children;" },
    transform: { filter: { id: /\/apps\/web\/client\/main\.tsx$/ }, handler: (code) => `import "../demo/visit.ts";\n${code}` },
  }, {
    name: "demo-page",
    transformIndexHtml: { order: "post", handler: (html) => html
      .replace(/\s*<link rel="(?:manifest|icon|apple-touch-icon)"[^>]*>/g, "")
      .replace('    <meta charset="utf-8" />', "")
      .replace("<head>", `<head>
    <meta charset="utf-8">
    <meta name="robots" content="noindex">
    <meta name="referrer" content="no-referrer">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'sha256-${hash}' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' blob:; img-src 'self' blob: data:; font-src 'self' data:; worker-src 'self' blob:; form-action 'none'">
    <script>${memory}</script>`)
      .replace("<body>", `<body>\n${readFileSync(here("bar.html"), "utf8")}`) },
  }],
}));

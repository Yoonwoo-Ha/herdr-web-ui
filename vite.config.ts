import { compressedAssets } from "./scripts/compressed-assets.ts";
import { serviceWorkerBuild } from "./scripts/service-worker-build.ts";
import { pdfjsAssets } from "./scripts/pdfjs-assets.ts";
import { themeBootstrapBuild } from "./scripts/theme-bootstrap-build.ts";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { taggedVersion } from "./shared/update.ts";


let revision: string | null = null;
try { revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch {}
// whether the tree differs from that commit, an untracked (not ignored) file included: it can go into the build, so such a
// build is not that revision (server/app-revision.ts trusts no dirty one)
let dirty = true;
try { dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=normal"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim() !== ""; } catch { /* non-Git build: unverified */ }
// a beta tag's version, where package.json still names the release before it; build.json carries it to the server
// (server/build-version.ts), so the page, Settings, /api/health and `ovis --version` say the same
let tags: string[] = [];
try { tags = execFileSync("git", ["tag", "--points-at", "HEAD"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).split("\n"); } catch { /* non-Git build: package.json's */ }
const version = taggedVersion(tags) ?? (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;

// agentSvgMarks.ts carries LobeHub Icons paths (MIT): their notice ships with every built client
const thirdPartyNotices: Plugin = {
  name: "third-party-notices",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "THIRD_PARTY_NOTICES.md", source: readFileSync("THIRD_PARTY_NOTICES.md", "utf8") });
  },
};

const buildRevision: Plugin = {
  name: "build-revision",
  generateBundle() {
    if (revision !== null) this.emitFile({ type: "asset", fileName: "build.json", source: `${JSON.stringify({ revision, dirty, version })}\n` });
  },
};

export default defineConfig(async ({ mode }) => ({
  // the theme boot script is emitted before compressedAssets and serviceWorkerBuild read the bundle
  plugins: [react(), thirdPartyNotices, pdfjsAssets(), buildRevision, themeBootstrapBuild(), compressedAssets(), serviceWorkerBuild(mode === "shell"),
    ...(mode === "shell" ? [(await import("./scripts/shell-build.ts")).shellBuild()] : [])],
  define: {
    __APP_REVISION__: JSON.stringify(revision),
    __APP_VERSION__: JSON.stringify(version),
    // test hooks (src/lib/crashProbe.ts): on only in the browser lane's demo build (scripts/demo-build.ts)
    __HERDR_TEST_HOOKS__: JSON.stringify(process.env["HERDR_TEST_HOOKS"] === "1"),
  },
  server: {
    port: 5173,
    proxy: {
      // not the string shorthand: Vite gives that changeOrigin, and the server's same-origin check
      // compares the browser's Origin (:5173) with the Host it was sent, which must stay :5173
      "/api": { target: "http://localhost:7317", changeOrigin: false },
      "/ws": { target: "ws://localhost:7317", ws: true },
    },
  },
  // Keep Vite 6's syntax targets when changing the bundler, including installed mobile clients.
  build: { outDir: mode === "shell" ? "dist-shell" : "dist", target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"],
    // every module the first screen loads goes into the entry chunk, so its CSS is one index-*.css in import order: a
    // module shared with a lazy surface (SettingsControls) otherwise lands in a common chunk whose stylesheet the page
    // links before index-*.css, and styles.css then wins every tie it lost before
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: "index", tags: ["$initial" as const] }] } } } },
  resolve: { alias: [
    { find: "@shared", replacement: new URL("./shared", import.meta.url).pathname },
  ] },
}));

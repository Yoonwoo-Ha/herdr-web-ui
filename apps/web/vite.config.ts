import { compressedAssets } from "../../scripts/compressed-assets.ts";
import { serviceWorkerBuild } from "../../scripts/service-worker-build.ts";
import { pdfjsAssets } from "../../scripts/pdfjs-assets.ts";
import { themeBootstrapBuild } from "../../scripts/theme-bootstrap-build.ts";
import { defineConfig, type Plugin } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { taggedVersion } from "../../packages/protocol/update.ts";


const web = fileURLToPath(new URL(".", import.meta.url));
const repo = fileURLToPath(new URL("../../", import.meta.url));

let revision: string | null = null;
try { revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch {}
// whether the tree differs from that commit, an untracked (not ignored) file included: it can go into the build, so such a
// build is not that revision (apps/host/services/updates/app-revision.ts trusts no dirty one)
let dirty = true;
try { dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=normal"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim() !== ""; } catch { /* non-Git build: unverified */ }
// a beta tag's version, where package.json still names the release before it; build.json carries it to the server
// (apps/host/platform/build-version.ts), so the page, Settings, /api/health and `ovis --version` say the same
let tags: string[] = [];
try { tags = execFileSync("git", ["tag", "--points-at", "HEAD"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).split("\n"); } catch { /* non-Git build: package.json's */ }
const version = taggedVersion(tags) ?? (JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { version: string }).version;

// agentSvgMarks.ts carries LobeHub Icons paths (MIT): their notice ships with every built client
const thirdPartyNotices: Plugin = {
  name: "third-party-notices",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "THIRD_PARTY_NOTICES.md", source: readFileSync(join(repo, "THIRD_PARTY_NOTICES.md"), "utf8") });
  },
};

const buildRevision: Plugin = {
  name: "build-revision",
  generateBundle() {
    if (revision !== null) this.emitFile({ type: "asset", fileName: "build.json", source: `${JSON.stringify({ revision, dirty, version })}\n` });
  },
};

// Wrap legacy client CSS in `@layer legacy` at transform time so Tailwind v4 utilities
// (`@layer utilities`) override legacy rules cleanly while keeping styles.css untouched on disk
// for generate-themes.ts, conventions.test.ts and styles.test.ts.
function legacyCssLayer(): Plugin {
  return {
    name: "ovis-legacy-css-layer",
    enforce: "pre",
    transform(code, id) {
      const [filePath, query] = id.split("?");
      if (!filePath || !filePath.endsWith(".css")) return null;
      if (query !== undefined && /(?:^|&)(?:raw|url)(?:=|&|$)/.test(query)) return null;
      const normalized = filePath.replaceAll("\\", "/");
      if (normalized.includes("/node_modules/")) return null;
      const match = /(?:^|\/)apps\/web\/src\/(.+\.css)$/.exec(normalized);
      if (!match) return null;
      const rel = match[1]!;
      if (rel === "tailwind.css" || rel.startsWith("fonts/") || rel === "components/PaneTerminal.css") return null;
      return { code: `@layer legacy {\n${code}\n}\n`, map: null };
    },
  };
}

// Mermaid registers its ELK layouts (elkjs, 1.6 MB) beside dagre, and no diagram the app draws asks for one. With them
// unregistered, a diagram that does (`layout: elk`, `flowchart-elk`) falls back to dagre through Mermaid's own
// getRegisteredLayoutAlgorithm, as in Mermaid's tiny build, and no elkjs chunk is built. Both edits must apply: a
// Mermaid whose registration reads otherwise fails the build instead of shipping elkjs again.
function mermaidWithoutElk(): Plugin {
  return {
    name: "ovis-mermaid-without-elk",
    apply: "build",
    enforce: "pre",
    transform(code, id) {
      if (!id.replaceAll("\\", "/").includes("/node_modules/mermaid/dist/") || !code.includes("elkLayoutLoaders")) return null;
      const loader = /import\("\.\/elk-[A-Za-z0-9_-]+\.mjs"\)/g;
      const registration = "...elkLayoutLoaders()";
      if (code.match(loader)?.length !== 1 || code.split(registration).length !== 2) {
        this.error(`Mermaid's ELK layout registration changed in ${id}: update mermaidWithoutElk in apps/web/vite.config.ts`);
      }
      return { code: code.replace(registration, "").replace(loader, 'Promise.reject(new Error("ELK layout is not bundled"))'), map: null };
    },
  };
}

export default defineConfig(async ({ mode }) => ({
  root: web,
  envDir: repo,
  // the theme boot script is emitted before compressedAssets and serviceWorkerBuild read the bundle
  plugins: [legacyCssLayer(), mermaidWithoutElk(), tailwindcss(), react(), thirdPartyNotices, pdfjsAssets(), buildRevision, themeBootstrapBuild(), compressedAssets(), serviceWorkerBuild(mode === "shell"),
    ...(mode === "shell" ? [(await import("../../scripts/shell-build.ts")).shellBuild()] : [])],
  define: {
    __APP_REVISION__: JSON.stringify(revision),
    __APP_VERSION__: JSON.stringify(version),
    // test hooks (apps/web/src/lib/crashProbe.ts): on only in the browser lane's demo build (scripts/demo-build.ts)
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
  build: { outDir: mode === "shell" ? "../../dist-shell" : "../../dist", emptyOutDir: true, target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"],
    // every module the first screen loads goes into the entry chunk, so its CSS is one index-*.css in import order: a
    // module shared with a lazy surface (SettingsControls) otherwise lands in a common chunk whose stylesheet the page
    // links before index-*.css, and styles.css then wins every tie it lost before
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: "index", tags: ["$initial" as const] }] } } } },
}));

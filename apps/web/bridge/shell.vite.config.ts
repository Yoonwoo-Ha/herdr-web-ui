import { join } from "node:path";
import { defineConfig, mergeConfig } from "vite";
import client from "../client/vite.config.ts";
import { beforeShell } from "../../../scripts/before-shell.ts";
import { compressedAssets } from "../../../scripts/compressed-assets.ts";
import { nextShell } from "../../../scripts/next-shell-build.ts";
import { serviceWorkerBuild } from "../../../scripts/service-worker-build.ts";
import { SHELL_OUT_DIR, shellBuild } from "../../../scripts/shell-build.ts";
import { aboutBuild, appVersion, PUBLIC } from "../../../scripts/site-root.ts";
import { NEXT_CHUNKS } from "./chunks.ts";

const about = aboutBuild();
/** The archive with the finished shell of 0.5.19, for PCs that still run it. */
const before = process.env["OVIS_BEFORE_SHELL"] || null;

/** The client as app.ovis.sh and the phone apps carry it, for the PCs of whoever is signed in. */
export default mergeConfig(client, defineConfig({
  base: "/", publicDir: PUBLIC,
  // tells which of the two is too old where this and a PC do not go together
  define: { __APP_VERSION__: JSON.stringify(appVersion()) },
  build: { outDir: `../../../${SHELL_OUT_DIR}`, rolldownOptions: { input: join(import.meta.dirname, "../client/first.html"), output: { codeSplitting: NEXT_CHUNKS } } },
  // what makes files stands before what packs them and tells the worker of them
  plugins: [{ name: "about-build", generateBundle() { for (const [fileName, source] of Object.entries(about)) this.emitFile({ type: "asset", fileName, source }); } },
    nextShell(), ...before === null ? [] : [beforeShell(before)], compressedAssets(), serviceWorkerBuild(true), shellBuild(before !== null)],
}));

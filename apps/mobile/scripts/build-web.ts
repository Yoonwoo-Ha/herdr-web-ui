/**
 * Assembles apps/mobile/www, what both apps carry: their own pages (apps/mobile/web) and the demo, built from
 * this checkout's client with the in-page PCs (apps/web/demo), so the app
 * can be tried with no PC, as App Review must. Run `bun run build:web` in apps/mobile/.
 *
 * OVIS_APP_URL names another https origin for the hosted shell than app.ovis.sh (APP_ORIGIN in
 * web/shell.js, and the native code's: hosted-origin.ts), for a test build whose relay pairing links
 * point at a shell served elsewhere. OVIS_APP_HOME=bundled keeps the app's own page as the first screen, where the
 * native code otherwise opens the hosted shell's (hosted-origin.ts, appHome).
 *
 * Both apps also carry the shell itself (bundled-shell.ts): OVIS_APP_SHELL=bundled, the default for a build of
 * the production origin, copies a release's verified archive (OVIS_APP_SHELL_ARCHIVE, _SHA256, _TAG: what a store
 * build takes), a folder (OVIS_APP_SHELL_DIR) or one built from this checkout into apps/mobile/bundled-shell, where the native
 * builds take it from; OVIS_APP_SHELL=hosted, the default with OVIS_APP_URL, loads it from the network instead.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDemo } from "../../web/demo/build.ts";
import { appShell, buildShell, packShell, provenanceOf, SHELL_ASSETS, shellSource, unpackRelease } from "./bundled-shell.ts";
import { appHome, appOrigin, writeNativeOrigin } from "./hosted-origin.ts";
import { writePages } from "./pages.ts";
import { pretendardCss } from "./pretendard.ts";

const app = join(import.meta.dir, "..");
const www = join(app, "www");
const appUrl = appOrigin(process.env["OVIS_APP_URL"]);
rmSync(www, { recursive: true, force: true });
await writePages(www);

if (appUrl) {
  const shellJs = join(www, "shell.js");
  const constant = 'export const APP_ORIGIN = "https://app.ovis.sh";';
  const script = readFileSync(shellJs, "utf8");
  if (!script.includes(constant)) throw new Error("shell.js no longer declares APP_ORIGIN the way build-web.ts replaces it");
  writeFileSync(shellJs, script.replace(constant, `export const APP_ORIGIN = ${JSON.stringify(appUrl)};`));
}
const home = appHome(process.env["OVIS_APP_HOME"], process.env["OVIS_APP_ACCOUNT"] !== "0");
if (home !== "hosted") {
  const shellJs = join(www, "shell.js");
  const constant = 'export const APP_HOME = "hosted";';
  const script = readFileSync(shellJs, "utf8");
  if (!script.includes(constant)) throw new Error("shell.js no longer declares APP_HOME the way build-web.ts replaces it");
  writeFileSync(shellJs, script.replace(constant, `export const APP_HOME = ${JSON.stringify(home)};`));
}
const shell = appShell(process.env["OVIS_APP_SHELL"], appUrl);
writeNativeOrigin(app, appUrl, home, shell);

const shellAssets = join(app, SHELL_ASSETS);
rmSync(shellAssets, { recursive: true, force: true });
if (shell === "bundled") {
  const source = shellSource(process.env);
  const from = source.kind === "folder" ? source.dir : mkdtempSync(join(tmpdir(), "ovis-app-shell-"));
  try {
    if (source.kind === "release") unpackRelease(source.archive, source.sha256, from);
    else if (source.kind === "checkout") buildShell(from);
    const packed = packShell(from, shellAssets, provenanceOf(source));
    const named = source.kind === "release" ? `release ${source.tag}` : source.kind === "folder" ? source.dir : "this checkout";
    console.log(`The apps carry the shell of ${named}: ${packed.files} files, ${(packed.bytes / 1048576).toFixed(1)} MB`);
  } finally {
    if (source.kind !== "folder") rmSync(from, { recursive: true, force: true });
  }
}

if (process.env["OVIS_APP_ACCOUNT"] === "0") {
  const shellJs = join(www, "shell.js");
  const constant = "export const ACCOUNT_SIGN_IN = true;";
  const script = readFileSync(shellJs, "utf8");
  if (!script.includes(constant)) throw new Error("shell.js no longer declares ACCOUNT_SIGN_IN the way build-web.ts replaces it");
  writeFileSync(shellJs, script.replace(constant, "export const ACCOUNT_SIGN_IN = false;"));
}

const demo = join(www, "demo");
buildDemo(demo);
// Use the same font files for the connect page and the demo.
writeFileSync(join(www, "pretendard.css"), pretendardCss(join(app, "../../apps/web/client/fonts/sans/font.css"), demo));

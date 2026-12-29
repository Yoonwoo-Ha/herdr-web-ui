import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** The same relative files for GitHub Pages and the two phone apps. No PC, shell, worker or test hooks. */
export function legacyDemoHtml(): string {
  return `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><base href="../">
<title>Ovis demo</title><script>
  const lang = new URLSearchParams(location.search).get("lang");
  const home = location.pathname.replace(/[/]app(?:[/]index[.]html)?[/]?$/, "/");
  location.replace(home + (/^(en|ko|ja|zh)$/.test(lang) ? "?lang=" + lang : "") + location.hash);
</script><a href="./">Ovis demo</a>`;
}

export function buildDemo(directory: string, site = false): void {
  const root = join(import.meta.dirname, "../../..");
  const result = Bun.spawnSync([process.execPath, "--bun", join(root, "node_modules/.bin/vite"), "build", "apps/web/client",
    "--config", "apps/web/demo/vite.config.ts", "--outDir", resolve(directory), "--emptyOutDir", "--logLevel", "warn"], { cwd: root });
  if (result.exitCode !== 0) throw new Error(`Cannot build the demo:\n${result.stderr.toString()}`);
  // The earlier iframe was also linked directly. Keep its bookmarks without a second copy of the assets.
  if (site) {
    mkdirSync(join(directory, "app"), { recursive: true });
    writeFileSync(join(directory, "app", "index.html"), legacyDemoHtml());
  }
}

if (import.meta.main) {
  if (!process.argv[2]) throw new Error("Usage: bun apps/web/demo/build.ts <directory>");
  buildDemo(process.argv[2], process.argv[3] === "--site");
}

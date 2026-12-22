/**
 * The app's own pages (apps/mobile/web) as the app carries them, with what they share with the web client built in: the
 * app has no TypeScript, and these pages must open with no network and no PC. Every rewrite fails the build when the page
 * no longer holds what it replaces.
 */
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const web = join(import.meta.dir, "../web");
/** The address rules, as the pages' sources import them. */
const RULES = "../../../packages/protocol/pc-address.ts";

/** `entry` and everything it imports as one module; `source`: its text, for one that is no file of its own. */
async function bundle(entry: string, source?: string): Promise<string> {
  const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm", ...(source === undefined ? {} : { files: { [entry]: source } }) });
  if (!built.success || built.outputs.length !== 1) throw new Error(`${entry} did not build into one file:\n${built.logs.map(String).join("\n")}`);
  return await built.outputs[0]!.text();
}

function swap(page: string, text: string, from: string, to: string): string {
  if (text.split(from).length !== 2) throw new Error(`${page} no longer holds ${from} once, the way pages.ts replaces it`);
  return text.replace(from, () => to);
}

/** Puts the pages into `www`. shell.js stays the file it is, as the native builds read its APP_ORIGIN and APP_HOME lines. */
export async function writePages(www: string): Promise<void> {
  cpSync(web, www, { recursive: true });
  const read = (file: string) => readFileSync(join(web, file), "utf8");
  writeFileSync(join(www, "pc-address.js"), await bundle(join(web, RULES)));
  writeFileSync(join(www, "shell.js"), swap("shell.js", read("shell.js"), `from "${RULES}"`, 'from "./pc-address.js"'));

  // error.html stands alone: Android serves it without the files beside it while a PC is open
  let page = read("error.html");
  const script = /<script type="module">\n([\s\S]*?)<\/script>/.exec(page)?.[1];
  if (script === undefined || !script.includes(`from "${RULES}"`)) throw new Error("error.html no longer has the inline script pages.ts builds the address rules into");
  const built = await bundle(join(web, "error.inline.js"), script);
  if (/<\/script|<!--/i.test(built)) throw new Error("error.html's built script holds text that would end it early in the page");
  page = swap("error.html", page, script, built);
  page = swap("error.html", page, '<link rel="stylesheet" href="shell.css">', `<style>${read("shell.css")}</style>`);
  page = swap("error.html", page, 'src="ovis-sheep.svg"', `src="data:image/svg+xml;base64,${readFileSync(join(web, "ovis-sheep.svg")).toString("base64")}"`);
  writeFileSync(join(www, "error.html"), page);
}

/**
 * Builds Ovis's own extension for Chrome (apps/browser-extension) into a folder that Chrome loads as it is: `bun scripts/build-extension.ts [folder]`.
 * Its code stays readable there, as whoever looks after Chrome's store has to be able to read it.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const FROM = resolve(import.meta.dir, "../apps/browser-extension");
/** All of it that is no code. */
const AS_IT_IS = ["manifest.json", "offscreen.html", "window.html", "window.css", "icons", "_locales"];

const CODE = ["worker.ts", "window.ts"], MADE = new Set([...AS_IT_IS, ...CODE.map((file) => file.replace(/ts$/, "js"))]);

export async function buildExtension(to: string): Promise<string[]> {
  // it is cleared first: of nothing but what this has made
  const others = existsSync(to) ? readdirSync(to).filter((name) => !MADE.has(name)) : [];
  if (others.length > 0) throw new Error(`${to} has other files in it (${others.slice(0, 3).join(", ")}): choose an empty folder`);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  const built = await Bun.build({ entrypoints: CODE.map((file) => join(FROM, file)), outdir: to, target: "browser", format: "esm", minify: false });
  if (!built.success) throw new AggregateError(built.logs, "the extension was not built");
  for (const file of AS_IT_IS) cpSync(join(FROM, file), join(to, file), { recursive: true });
  return built.outputs.map(({ path }) => path);
}

if (import.meta.main) {
  const to = resolve(process.argv[2] ?? "dist-extension");
  await buildExtension(to);
  console.log(`Ovis's extension is in ${to}: load it at chrome://extensions with "Load unpacked"`);
}

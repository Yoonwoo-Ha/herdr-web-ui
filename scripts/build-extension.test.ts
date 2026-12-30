import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "./build-extension.ts";

test("the extension is built into a folder of its own, again and again, and clears none that has anything else in it", async () => {
  const to = mkdtempSync(join(tmpdir(), "ovis-extension-"));
  try {
    await buildExtension(to);
    await buildExtension(to);
    expect(readdirSync(to).toSorted()).toEqual(["_locales", "icons", "manifest.json", "offscreen.html", "window.css", "window.html", "window.js", "worker.js"]);
    writeFileSync(join(to, "worker.ts"), "somebody's own");
    expect(await buildExtension(to).then(() => "it did", (error: Error) => error.message)).toContain("worker.ts");
    expect([existsSync(join(to, "worker.ts")), existsSync(join(to, "manifest.json"))]).toEqual([true, true]);
  } finally { rmSync(to, { recursive: true, force: true }); }
});

import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Metafile, thirdPartyLicenses } from "./third-party.ts";

// a workspace like the checkout: packages in the root node_modules, one nested copy, and the app two folders down.
// It sits in the checkout, as the real build's packages do: Bun names an input on another Windows drive (the
// runner's temp folder is on C:, the checkout on D:) by a path that does not resolve back.
const cache = join(import.meta.dir, "..", ".cache");
mkdirSync(cache, { recursive: true });
const root = mkdtempSync(join(cache, "third-party-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const plant = (path: string, files: Record<string, string>) => {
  mkdirSync(join(root, path), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, path, name), text);
};
const manifest = (name: string, version: string, license: string, extra: object = {}) => JSON.stringify({ name, version, license, main: "index.js", ...extra });
plant("node_modules/electron-updater", { "package.json": manifest("electron-updater", "6.8.11", "MIT"), LICENSE: "updater licence", "index.js": `module.exports = "updater " + require("fs-extra");` });
plant("node_modules/electron-updater/node_modules/fs-extra", { "package.json": manifest("fs-extra", "10.1.0", "MIT"), LICENSE: "nested fs-extra licence", "index.js": `module.exports = "fs-extra 10";` });
plant("node_modules/fs-extra", { "package.json": manifest("fs-extra", "11.3.1", "MIT"), LICENSE: "top fs-extra licence", "index.js": `module.exports = "fs-extra 11";` });
plant("node_modules/@scope/own", { "package.json": manifest("@scope/own", "1.0.0", "MIT", { author: "Someone" }), "index.js": `module.exports = "own";` });
plant("node_modules/closed", { "package.json": manifest("closed", "2.0.0", "UNLICENSED"), "index.js": `module.exports = "closed";` });

/** Bun's real metafile for an app entry of these lines, with paths from this process's folder as `bun build` writes them from its own */
async function bundle(...lines: string[]): Promise<Metafile> {
  plant("apps/desktop/src", { "main.ts": lines.join("\n") });
  const built = await Bun.build({ entrypoints: [join(root, "apps/desktop/src/main.ts")], target: "node", format: "cjs", metafile: true });
  if (!built.success || !built.metafile) throw new Error(`the test bundle did not build: ${built.logs.map(({ message }) => message).join("\n")}`);
  return built.metafile as Metafile;
}

describe("thirdPartyLicenses", () => {
  it("lists the packages whose files are in the bundle, a nested copy at its own version, and no package a string only names", async () => {
    const meta = await bundle(
      `import updater from "electron-updater";`,
      `import own from "@scope/own";`,
      "console.log(updater, own, `\n// ../../node_modules/closed/index.js\n// ../../node_modules/fs-extra/index.js\n`);",
    );
    const { names, text } = thirdPartyLicenses(meta, process.cwd(), ["electron-updater"]);
    expect(names).toEqual(["@scope/own", "electron-updater", "fs-extra"]);
    expect(text).toContain("fs-extra 10.1.0 (MIT)\n\nnested fs-extra licence");
    expect(text).not.toContain("top fs-extra licence");
    expect(text).toContain("@scope/own 1.0.0 (MIT)\n\nCopyright (c) Someone");
  });

  it("reads a metafile written with Windows separators, and leaves out a file that gave the bundle no bytes", () => {
    const meta: Metafile = { outputs: { "./main.js": { inputs: {
      [`..\\..\\node_modules\\electron-updater\\index.js`]: { bytesInOutput: 10 },
      [`..\\..\\node_modules\\closed\\index.js`]: { bytesInOutput: 0 },
    } } } };
    expect(thirdPartyLicenses(meta, join(root, "apps", "desktop"), ["electron-updater"]).names).toEqual(["electron-updater"]);
  });

  it("refuses a bundle without electron-updater, rather than writing a list that misses it", async () => {
    const meta = await bundle(`import own from "@scope/own";`, "console.log(own);");
    expect(() => thirdPartyLicenses(meta, process.cwd(), ["electron-updater"])).toThrow("lacks electron-updater (it found 1 packages in the build's metafile)");
  });

  it("refuses a bundled package that ships no licence file and is not MIT", async () => {
    const meta = await bundle(`import updater from "electron-updater";`, `import closed from "closed";`, "console.log(updater, closed);");
    expect(() => thirdPartyLicenses(meta, process.cwd(), ["electron-updater"])).toThrow("closed has no license file to ship");
  });
});

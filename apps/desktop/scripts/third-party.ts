import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

/** What `bun build --metafile` writes: for each output, the input files that gave it bytes, as paths from the folder the build ran in. */
export type Metafile = { outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }> };

/**
 * The licence texts of the packages Bun bundled, for THIRD_PARTY_LICENSES.txt. They come from the build's metafile, so
 * only files that gave an output bytes count, never a path that merely appears in the bundle's text. A file's package
 * is the folder after the last `node_modules/` in its path (the app's own, the workspace root's, or a copy nested under
 * the package that needs it), read from that folder so the version listed is the one that ships.
 *
 * Throws when a name in `required` is not among them: the app would otherwise ship without its notices.
 */
export function thirdPartyLicenses(meta: Metafile, from: string, required: readonly string[]): { names: string[]; text: string } {
  const dirs = new Map<string, string>();
  for (const output of Object.values(meta.outputs)) {
    for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
      const match = bytesInOutput > 0 ? /^(.*node_modules\/)((?:@[^/]+\/)?[^/]+)\//.exec(input.replaceAll("\\", "/")) : null;
      if (match) dirs.set(resolve(from, match[1]! + match[2]!), match[2]!);
    }
  }
  const packages = [...dirs].map(([dir, name]) => ({ dir, name })).sort((a, b) => a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir));
  const names = packages.map((entry) => entry.name);
  const missing = required.filter((name) => !names.includes(name));
  if (missing.length > 0) throw new Error(`The bundle's licence list lacks ${missing.join(", ")} (it found ${names.length} packages in the build's metafile)`);
  const texts = packages.map(({ dir, name }) => {
    const { version, license, author } = JSON.parse(readFileSync(resolve(dir, "package.json"), "utf8")) as { version: string; license: string; author?: string | { name: string } };
    const file = readdirSync(dir).find((entry) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(entry));
    // a few MIT packages publish no license file: their package.json names the license and the author
    if (!file && license !== "MIT") throw new Error(`${name} has no license file to ship`);
    const text = file ? readFileSync(resolve(dir, file), "utf8").trim() : `Copyright (c) ${typeof author === "string" ? author : author?.name ?? `the ${name} authors`}\n\n${MIT}`;
    return `${name} ${version} (${license})\n\n${text}\n`;
  });
  return { names, text: texts.join("\n" + "-".repeat(72) + "\n\n") };
}

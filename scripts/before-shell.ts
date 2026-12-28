/**
 * The hosted shell and the phone apps are updated at another time than a PC, so they go on opening one that still runs
 * 0.5.19: by the finished shell of that release, at `/s/<server_id>/before/`. It is unpacked here as it was published and
 * not built, and its source is not in this repository any more. A build has it only when it is given the archive
 * (OVIS_BEFORE_SHELL), and says so in its pages; in every other build nothing here does anything.
 *
 * That client takes its PC from any path that begins with `/s/<id>/`, so nothing in it is changed but the address of the
 * manifest: what somebody installs from there is the app of the PC, which opens at `/s/<id>/`. A fix goes into a branch
 * from its tag, whose archive takes the place of this one. It goes once no PC that old is to be opened any more.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import type { Plugin } from "vite";

/** `dist-shell.tar.gz` of the release; release.yml checks who made it (its attestation) before it hands it over. */
export const BEFORE = { tag: "v0.5.19", sha256: "92009ed9cda6cc787cb8c26df5330b330915a2d1d0d45ad40c01c39480a6ef26" } as const;
export const BEFORE_PAGE = "before.html";
export const BEFORE_META = "ovis-before", BEFORE_MARK = `<meta name="${BEFORE_META}" content="1" />`;
/** Its render host: it asks for that beside the page that it is. */
export const BEFORE_RENDER = "/s/:id/before/~render";

const MANIFEST = 'href="manifest.webmanifest';

/** Its first page, for an address one step further down. */
export function beforeIndexHtml(html: string): string {
  if (html.split(MANIFEST).length !== 2) throw new Error(`the index.html of ${BEFORE.tag} must link its manifest once`);
  return html.replace(MANIFEST, 'href="../manifest.webmanifest');
}

/** What of the archive joins the shell: its hashed files, and its first page by another name. The rest the shell has itself, and packs all of it anew. */
export function beforeFiles(from: string): Map<string, Buffer> {
  const assets = readdirSync(join(from, "assets"), { recursive: true, withFileTypes: true }).filter((file) => file.isFile() && !/\.(?:gz|br)$|^404\.html$/.test(file.name)).map((file) => join(file.parentPath, file.name));
  return new Map([[BEFORE_PAGE, Buffer.from(beforeIndexHtml(readFileSync(join(from, "index.html"), "utf8")))], ...assets.map((path): [string, Buffer] => [path.slice(from.length + 1).split(sep).join("/"), readFileSync(path)])]);
}

/** A name with the mark of what is in its file: where the shell has one of that name, it is the same file, though it stands unpacked in a build that has not minified it yet. */
const MARKED = /-[\w-]{8,}\.\w+$/;
/** Those that the shell does not have by itself. A name without such a mark that both have must be the same file: one address cannot give both. */
export function missingFrom(has: (name: string) => string | Uint8Array | undefined, files: ReadonlyMap<string, Buffer>): [string, Buffer][] {
  const other = [...files].filter(([name, content]) => { const own = has(name); return own !== undefined && !MARKED.test(name) && !Buffer.from(own as string).equals(content); }).map(([name]) => name);
  if (other.length > 0) throw new Error(`${other.length} files of ${BEFORE.tag} are other files than the shell's of their names: ${other.slice(0, 20).join(", ")}`);
  return [...files].filter(([name]) => has(name) === undefined);
}

export function unpackBefore(archive: string, into: string, sha256: string = BEFORE.sha256): void {
  const is = createHash("sha256").update(readFileSync(archive)).digest("hex");
  if (is !== sha256) throw new Error(`${archive} is not the dist-shell.tar.gz of ${BEFORE.tag}: its SHA-256 is ${is}, not ${sha256}`);
  const { exitCode, stderr } = Bun.spawnSync(["tar", "-xzf", archive, "-C", into, "--no-same-owner", "--no-same-permissions"]);
  if (exitCode !== 0) throw new Error(`${archive} could not be unpacked: ${stderr.toString()}`);
}

/** It stands behind what makes files (nextShell) and before what packs them and tells the worker of them (compressedAssets, serviceWorkerBuild). */
export function beforeShell(archive: string): Plugin {
  return {
    name: "before-shell",
    apply: "build",
    generateBundle(_options, bundle) {
      const from = mkdtempSync(join(tmpdir(), "ovis-before-"));
      try {
        unpackBefore(archive, from);
        const own = (name: string): string | Uint8Array | undefined => { const file = bundle[name]; return file && (file.type === "chunk" ? file.code : file.source); };
        for (const [fileName, source] of missingFrom(own, beforeFiles(from))) this.emitFile({ type: "asset", fileName, source });
      } finally { rmSync(from, { recursive: true, force: true }); }
    },
  };
}

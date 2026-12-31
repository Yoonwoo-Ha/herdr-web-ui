/**
 *   bun scripts/release-guards.ts --base <sha> [--origin-tags]   Fast checks skip a version already released or on the base.
 *   bun scripts/release-guards.ts --release X.Y.Z   release.yml preflight: this tree, checked as the release X.Y.Z
 *   bun scripts/release-guards.ts --worker-deployed after `wrangler deploy`: records the Worker in apps/telemetry/deployed.json
 *   bun scripts/release-guards.ts --gates-at <sha> --artifact <kind>[,<kind>...]
 *                                                   a workflow that publishes a commit the release check never saw (beta,
 *                                                   the site, previews, the relay): every release gate that applies to a
 *                                                   kind it ships, pending ones included, on that commit
 *
 * Fast checks list tag names on origin without fetching release trees. Local and publishing checks read local tags.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as ts from "typescript/ast";
import { parseSourceFile } from "./ts-api.ts";
import { releaseNotes } from "./release-notes.ts";
import { SUMMARIES_FILE } from "../apps/host/services/updates/release-notes.ts";
import { type ArtifactKind, gateProblems, GATES_FILE, gatesFor, missingGates, readArtifactKinds, readGates } from "./release-gates.ts";

const root = resolve(import.meta.dir, "..");

export const WORKER_SOURCES = ["apps/telemetry/worker.ts", "packages/protocol/telemetry.ts", "packages/protocol/telemetry-settings.ts"];
export const DEPLOYED_FILE = "apps/telemetry/deployed.json";
/**
 * A relative import's folders say where a file sits, not what the Worker runs, so it counts as `./<file name>`:
 * moving the sources keeps the fingerprint, while any other edit, an import of a different file included, changes it.
 * Only real module specifiers are read, from the syntax tree; import-looking text inside a string counts as written.
 */
function relativeImportsAsNames(source: string): string {
  const file = parseSourceFile("source.ts", source, ts.ScriptKind.TS);
  const edits: { start: number; end: number; text: string }[] = [];
  const visit = (node: ts.Node): void => {
    let specifier: ts.Node | undefined;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) specifier = node.moduleSpecifier;
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) specifier = node.arguments[0];
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) specifier = node.argument.literal;
    if (specifier !== undefined && ts.isStringLiteralLikeNode(specifier) && /^\.\.?\//.test(specifier.text)) {
      edits.push({ start: specifier.getStart(file) + 1, end: specifier.getEnd() - 1, text: `./${specifier.text.slice(specifier.text.lastIndexOf("/") + 1)}` });
    }
    node.forEachChild(visit);
  };
  visit(file);
  return edits.sort((a, b) => b.start - a.start).reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), source);
}
export const workerFingerprint = (sources: string[]): string => {
  const hash = createHash("sha256");
  for (const source of sources) hash.update(relativeImportsAsNames(source.replace(/\r\n/g, "\n"))).update("\0");
  return hash.digest("hex");
};

/** The strict Worker refuses a settings snapshot whose keys or values it does not know, so an app that sends a newer one loses its events. */
export function workerProblems(current: string, deployed: string | undefined): string[] {
  if (current === deployed) return [];
  return [`${WORKER_SOURCES.join(" or ")} changed since the Worker was last deployed (${DEPLOYED_FILE}). The deployed Worker refuses a settings snapshot with a key or value it does not know, so this release's events would be lost. Any edit to those files counts, comments and client-only exports included; a redeploy that changes nothing is the expected cost. Deploy the Worker first (apps/telemetry/README.md: database columns, then \`bunx wrangler deploy\` from apps/telemetry/), then run \`bun scripts/release-guards.ts --worker-deployed\` and commit ${DEPLOYED_FILE} in the release PR (or a follow-up PR when it already merged).`];
}

export function metadataProblems(read: (path: string) => string, version: string): string[] {
  try {
    releaseNotes(version, version, read("herdr-plugin.toml"), read("CHANGELOG.md"), read(SUMMARIES_FILE));
    return [];
  } catch (error) {
    return [`${(error as Error).message}. A release PR bumps package.json and herdr-plugin.toml, cuts the CHANGELOG.md section and writes ${SUMMARIES_FILE} (docs/development.md#releasing).`];
  }
}

/**
 * The files of GitHub's latest release that ovis.sh hands out (ovis-site/_redirects) and that release.yml attaches to no
 * release. A release becomes the latest as it is published, and from then on such a link ends in a 404.
 */
export function siteFileProblems(read: (path: string) => string | null): string[] {
  const attached = read(".github/workflows/release.yml") ?? "";
  const linked = [...(read("ovis-site/_redirects") ?? "").matchAll(/\/releases\/latest\/download\/([\w.-]+)/g)].map(([, name]) => name!);
  const missing = [...new Set(linked)].filter((name) => !attached.includes(name));
  return missing.length ? [`ovis-site/_redirects hands out ${missing.join(", ")} of GitHub's latest release, which this release becomes, and .github/workflows/release.yml attaches no such file. Take them off the site first: #8916 does so for the desktop app.`] : [];
}

function git(cwd: string, ...args: string[]): { ok: boolean; out: string } {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stderr: "pipe" });
  return { ok: result.exitCode === 0, out: result.stdout.toString() };
}

export interface Verdict {
  version: string | null;
  problems: string[];
}

/**
 * gateProblems over every gate that applies to one of `kinds`, pending ones included, with each file read from commit
 * `sha`: a release's check for a commit published outside a release.
 */
export function gatesAt(cwd: string, sha: string, kinds: readonly ArtifactKind[]): string[] {
  if (!git(cwd, "rev-parse", "-q", "--verify", `${sha}^{commit}`).ok) throw new Error(`No commit ${sha} in this checkout: fetch it first.`);
  // a tree entry's mode, or null when the commit's tree has no such path
  const mode = (path: string): string | null => {
    const listed = git(cwd, "ls-tree", sha, "--", path);
    if (!listed.ok) throw new Error(`Cannot list ${path} at ${sha}: the gates cannot be checked.`);
    if (listed.out === "") return null;
    const found = /^(\d{6}) /.exec(listed.out)?.[1];
    if (found === undefined) throw new Error(`Cannot read ${path}'s entry at ${sha}: the gates cannot be checked.`);
    return found;
  };
  // absent only when the commit's tree has no such path. Each folder on the way must be a folder and the path a regular
  // file: a symlink reads as its target's path here while a checkout follows it, and any other failed read blocks too.
  const read = (path: string): string | null => {
    const parts = path.split("/");
    for (let depth = 1; depth <= parts.length; depth++) {
      const at = parts.slice(0, depth).join("/");
      const entry = mode(at);
      if (entry === null) return null;
      if (entry === "120000") throw new Error(`${at} at ${sha} is a symlink, which a checkout follows: the gates cannot be checked through it.`);
      const expected = depth === parts.length ? ["100644", "100755"] : ["040000"];
      if (!expected.includes(entry)) throw new Error(`${at} at ${sha} has mode ${entry}, not a ${depth === parts.length ? "regular file" : "folder"}: the gates cannot be checked.`);
    }
    const shown = git(cwd, "show", `${sha}:${path}`);
    if (!shown.ok) throw new Error(`Cannot read ${path} at ${sha}: the gates cannot be checked.`);
    return shown.out;
  };
  const gates = read(GATES_FILE);
  return gateProblems(read, gatesFor(gates === null ? missingGates() : readGates(gates), kinds));
}

function releaseTags(cwd: string, source: "local" | "origin"): string[] {
  if (source === "local") return git(cwd, "tag", "--list").out.split("\n").filter(Boolean);
  const result = git(cwd, "ls-remote", "--tags", "--refs", "origin", "refs/tags/v*");
  if (!result.ok) throw new Error("Could not list release tags on origin.");
  return result.out.split("\n").filter(Boolean).map((line) => {
    const tag = /^[0-9a-f]+\trefs\/tags\/(v.*)$/.exec(line)?.[1];
    if (!tag) throw new Error("Git returned an invalid release tag listing.");
    return tag;
  });
}

export function check(cwd: string, publishing: boolean, base?: string, tagSource: "local" | "origin" = "local"): Verdict {
  const read = (path: string) => readFileSync(join(cwd, path), "utf8");
  const readOrNull = (path: string) => (existsSync(join(cwd, path)) ? read(path) : null);
  const version = (JSON.parse(read("package.json")) as { version: string }).version;
  const tags = releaseTags(cwd, tagSource);
  if (!tags.some((tag) => /^v\d/.test(tag))) throw new Error(tagSource === "origin"
    ? "No release tags found on origin."
    : "No v* tags: fetch them first (git fetch --tags), or a release cannot be told apart from any other tree.");
  if (!publishing && tags.includes(`v${version}`)) return { version: null, problems: [] };
  const before = base && !publishing ? git(cwd, "show", `${base}:package.json`) : null;
  if (before?.ok && (JSON.parse(before.out) as { version: string }).version === version) return { version: null, problems: [] };

  let deployed: string | undefined;
  try { deployed = (JSON.parse(read(DEPLOYED_FILE)) as { sha256?: string }).sha256; } catch { /* never recorded */ }
  return {
    version,
    problems: [
      ...metadataProblems(read, version),
      ...workerProblems(workerFingerprint(WORKER_SOURCES.map(read)), deployed),
      ...gateProblems(readOrNull, existsSync(join(cwd, GATES_FILE)) ? readGates(read(GATES_FILE)) : publishing ? missingGates() : []),
      ...(publishing ? siteFileProblems(readOrNull) : []),
    ],
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--worker-deployed") {
    const sha256 = workerFingerprint(WORKER_SOURCES.map((path) => readFileSync(join(root, path), "utf8")));
    writeFileSync(join(root, DEPLOYED_FILE), JSON.stringify({
      sha256,
      about: `sha256 of ${WORKER_SOURCES.join(" + ")} as last deployed; written by bun scripts/release-guards.ts --worker-deployed after bunx wrangler deploy`,
    }, null, 2) + "\n");
    console.log(`${DEPLOYED_FILE}: ${sha256}`);
  } else if (args[0] === "--gates-at") {
    const [, sha, artifact, kinds, ...rest] = args;
    let problems: string[];
    try {
      if (sha === undefined || sha.startsWith("--") || artifact !== "--artifact" || kinds === undefined || rest.length > 0) throw new Error("Usage: --gates-at <sha> --artifact <kind>[,<kind>...], nothing more.");
      problems = gatesAt(root, sha, readArtifactKinds(kinds));
    } catch (error) {
      problems = [(error as Error).message];
    }
    for (const problem of problems) console.error(`::error::${problem}`);
    if (problems.length > 0) process.exit(1);
    console.log(`Release gates hold at ${sha}.`);
  } else {
    const publishing = args[0] === "--release";
    const base = args[0] === "--base" ? args[1] : undefined;
    if (base && !git(root, "show", `${base}:package.json`).ok) console.log(`::warning::Cannot read package.json at --base ${base}; checking HEAD as a release.`);
    const verdict = check(root, publishing, base || undefined, args[0] === "--base" && args[2] === "--origin-tags" ? "origin" : "local");
    if (publishing && verdict.version !== args[1]) verdict.problems.unshift(`package.json version ${verdict.version} is not the requested ${args[1] ?? "(none)"}.`);
    if (verdict.version === null) console.log("Not a release (package.json's version is tagged, or the base already has it): nothing to check.");
    for (const problem of verdict.problems) console.error(`::error::${problem}`);
    if (verdict.problems.length > 0) process.exit(1);
    if (verdict.version !== null) console.log(`Release ${verdict.version}: telemetry Worker, release gates and release metadata are in order.`);
  }
}

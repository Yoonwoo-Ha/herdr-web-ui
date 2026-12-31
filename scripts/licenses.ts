/**
 * The licence policy of what Ovis installs and ships (scripts/licenses.json):
 *   - every installed package (scoped ones and nested node_modules included) carries a licence from the allow-list, or
 *     one of `exceptions`, reviewed by name and version;
 *   - an exception is fine only while it ships unmodified (its licence asks for changed files to be published), so no
 *     patchedDependencies entry, patch file or tracked folder may name it, and a new version needs a new review;
 *   - `declared` gives the licence of a package whose package.json names none, read from the LICENSE file inside the
 *     installed package, pinned to that version;
 *   - every runtime dependency a manifest lists is named in THIRD_PARTY_NOTICES.md.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Installed { name: string; version: string; license: string | null }
export interface Pinned { name: string; version: string; license: string }
export interface Exception extends Pinned { platforms?: string; upstream: string; reason: string; recheck: string }
export interface Policy { allow: string[]; declared: (Pinned & { evidence: string })[]; exceptions: Exception[] }
export interface Manifest { path: string; dependencies?: Record<string, string>; patchedDependencies?: Record<string, string> }
export interface Tree {
  installed: Installed[];
  manifests: Manifest[];
  tracked: string[];
  notices: string;
}

/** The manifests whose installs ship: the web and server root, the mobile shell and the desktop app. */
export const MANIFESTS = ["package.json", "apps/mobile/package.json", "apps/desktop/package.json"];

/** Every package under the node_modules folders given, read from its package.json; one row per name and version. */
export function installedPackages(roots: readonly string[]): Installed[] {
  const seen = new Map<string, Installed>();
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if ((!entry.isDirectory() && !entry.isSymbolicLink()) || entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.name.startsWith("@")) { walk(path); continue; }
      const manifest = join(path, "package.json");
      if (existsSync(manifest)) {
        const json = JSON.parse(readFileSync(manifest, "utf8")) as { name?: string; version?: string; license?: unknown; licenses?: unknown };
        if (typeof json.name === "string" && typeof json.version === "string") {
          const key = `${json.name}@${json.version}`;
          if (!seen.has(key)) seen.set(key, { name: json.name, version: json.version, license: licenseOf(json) });
        }
      }
      walk(join(path, "node_modules"));
    }
  };
  for (const root of roots) walk(root);
  return [...seen.values()].sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
}

function licenseOf(json: { license?: unknown; licenses?: unknown }): string | null {
  if (typeof json.license === "string") return json.license;
  if (json.license && typeof json.license === "object" && typeof (json.license as { type?: unknown }).type === "string") return (json.license as { type: string }).type;
  if (Array.isArray(json.licenses)) {
    const types = json.licenses.map((entry: unknown) => typeof entry === "string" ? entry : (entry as { type?: unknown } | null)?.type).filter((type): type is string => typeof type === "string");
    if (types.length) return types.join(" OR ");
  }
  return null;
}

/**
 * Whether an SPDX expression is allowed: one allowed side of an OR is enough, every side of an AND must be, AND binds
 * tighter than OR, and a parenthesised group is one operand. `X WITH exception` counts as X.
 */
export function allowed(expression: string, allow: readonly string[]): boolean {
  const ids = new Set(allow.map((id) => id.toLowerCase()));
  const tokens = expression.match(/[()]|[^\s()]+/g) ?? [];
  let at = 0;
  const keyword = (word: string): boolean => tokens[at]?.toUpperCase() === word && (at++, true);
  const either = (): boolean => {
    let ok = both();
    while (keyword("OR")) ok = both() || ok;
    return ok;
  };
  const both = (): boolean => {
    let ok = operand();
    while (keyword("AND")) ok = operand() && ok;
    return ok;
  };
  const operand = (): boolean => {
    if (tokens[at] === "(") {
      at++;
      const ok = either();
      if (tokens[at++] !== ")") throw new Error(`unbalanced licence expression: ${expression}`);
      return ok;
    }
    const id = tokens[at++];
    if (id === undefined || id === ")") throw new Error(`incomplete licence expression: ${expression}`);
    if (keyword("WITH")) at++;
    return ids.has(id.toLowerCase());
  };
  const ok = either();
  if (at !== tokens.length) throw new Error(`unreadable licence expression: ${expression}`);
  return ok;
}

/** Whether the notices name the package itself, not only a longer name that starts or ends with it (`react` in `react-dom`). */
const namedIn = (notices: string, name: string): boolean =>
  new RegExp(`(?<![\\w@/.-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/-])`).test(notices);

const exceptionFor = (policy: Policy, name: string): Exception | undefined =>
  policy.exceptions.find((exception) => exception.name === name || (exception.platforms !== undefined && name.startsWith(exception.platforms)));

/** What breaks the policy, one sentence each, saying what to do; empty when the tree holds it. */
export function licenceProblems(tree: Tree, policy: Policy): string[] {
  const problems: string[] = [];
  const installedNames = new Set(tree.installed.map((pkg) => pkg.name));
  for (const pkg of tree.installed) {
    const declared = policy.declared.find((entry) => entry.name === pkg.name && entry.version === pkg.version);
    const license = declared?.license ?? pkg.license;
    if (license === null) {
      problems.push(`${pkg.name}@${pkg.version} names no licence in its package.json: read the LICENSE file inside the installed package and add it to "declared" in scripts/licenses.json, pinned to this version.`);
      continue;
    }
    if (allowed(license, policy.allow)) continue;
    const exception = exceptionFor(policy, pkg.name);
    if (exception === undefined) {
      problems.push(`${pkg.name}@${pkg.version} is under ${license}, which is not on the allow-list in scripts/licenses.json: replace it with a permissively licensed package, or get the lead's reviewed exception first.`);
    } else if (exception.version !== pkg.version || exception.license !== license) {
      problems.push(`${pkg.name}@${pkg.version} (${license}) was reviewed as ${exception.name}@${exception.version} (${exception.license}): before changing its exception in scripts/licenses.json, recheck ${exception.recheck}.`);
    }
  }
  for (const entry of [...policy.declared, ...policy.exceptions]) {
    if (!installedNames.has(entry.name)) problems.push(`scripts/licenses.json lists ${entry.name}@${entry.version}, which is no longer installed: delete its entry.`);
  }
  // an exception ships only as it came: its licence would ask for changed files to be published
  for (const exception of policy.exceptions) {
    const named = (text: string): boolean => text === exception.name || text.startsWith(`${exception.name}@`) || (exception.platforms !== undefined && text.startsWith(exception.platforms));
    for (const manifest of tree.manifests) {
      for (const key of Object.keys(manifest.patchedDependencies ?? {})) {
        if (named(key)) problems.push(`${manifest.path} patches ${key}, an exception under ${exception.license} that Ovis may only ship unmodified: drop the patch, or get the lead to review publishing the changed files.`);
      }
    }
    for (const path of tree.tracked) {
      const patch = /(?:^|\/)patches\/([^/]+)\.patch$/.exec(path)?.[1];
      if (patch !== undefined && named(decodeURIComponent(patch))) problems.push(`${path} is a patch of ${exception.name}, an exception under ${exception.license} that Ovis may only ship unmodified: delete it.`);
      else if (path.split("/").slice(0, -1).some(named)) problems.push(`${path} sits in a folder named after ${exception.name}, which looks like a vendored copy of an exception under ${exception.license}: Ovis uses it only as installed, unmodified.`);
    }
  }
  for (const manifest of tree.manifests) {
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (!namedIn(tree.notices, name)) problems.push(`${manifest.path} depends on ${name}, which THIRD_PARTY_NOTICES.md does not name: add its licence and copyright notice there.`);
    }
  }
  return problems;
}

export function readTree(root: string, tracked: readonly string[]): Tree {
  const manifests = MANIFESTS.filter((path) => existsSync(join(root, path))).map((path) => ({ path, ...(JSON.parse(readFileSync(join(root, path), "utf8")) as Omit<Manifest, "path">) }));
  return {
    installed: installedPackages(MANIFESTS.map((path) => join(root, path.replace(/package\.json$/, ""), "node_modules"))),
    manifests,
    tracked: [...tracked],
    notices: readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8"),
  };
}

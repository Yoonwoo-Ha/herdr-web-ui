import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bunFloor } from "../../packages/protocol/bun-requirement.ts";
import { root } from "../shell-workflow-rules.ts";
import type { Guard } from "./guard.ts";

const SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides"] as const;
type Manifest = { packageManager?: string; engines?: { bun?: string }; workspaces?: string[] } & Partial<Record<(typeof SECTIONS)[number], Record<string, string>>>;
const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** What the toolchain guards read: every manifest (the root first) and every file that names a Bun version. */
type Toolchain = {
  manifests: { path: string; manifest: Manifest }[];
  setupCi: string | undefined;
  workflows: { name: string; text: string }[];
  contributing: string;
};

const read = (path: string): string => readFileSync(join(root, path), "utf8");

function real(): Toolchain {
  const rootManifest = JSON.parse(read("package.json")) as Manifest;
  // The root, each workspace, and the deploy tools under .github (their own lockfile, outside the workspaces).
  const paths = [
    "package.json",
    ...(rootManifest.workspaces ?? []).map((workspace) => `${workspace}/package.json`),
    ...readdirSync(join(root, ".github"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && readdirSync(join(root, ".github", entry.name)).includes("package.json"))
      .map((entry) => `.github/${entry.name}/package.json`),
  ];
  const action = Bun.YAML.parse(read(".github/actions/setup-ci/action.yml")) as { inputs: Record<string, { default?: string }> };
  return {
    manifests: paths.map((path) => ({ path, manifest: JSON.parse(read(path)) as Manifest })),
    setupCi: action.inputs["bun-version"]?.default,
    workflows: readdirSync(join(root, ".github/workflows")).filter((name) => name.endsWith(".yml")).sort()
      .map((name) => ({ name, text: read(`.github/workflows/${name}`) })),
    contributing: read("CONTRIBUTING.md"),
  };
}

const bunOf = (input: Toolchain): string | undefined => /^bun@(.+)$/.exec(input.manifests[0]?.manifest.packageManager ?? "")?.[1];
const majorMinor = (version: string): string => version.split(".").slice(0, 2).join(".");

function withRootDev(input: Toolchain, name: string, spec: string): Toolchain {
  const copy = structuredClone(input);
  const rootManifest = copy.manifests[0]!.manifest;
  rootManifest.devDependencies = { ...rootManifest.devDependencies, [name]: spec };
  return copy;
}

// The manifests the other guards read come from this list: without it they would check the root and the .github tools only.
const WORKSPACES_FIX = "List every workspace in the workspaces array of the root package.json, so that each workspace's manifest is read and checked.";
export const rootWorkspaces: Guard<Toolchain> = {
  name: "the root package.json lists its workspaces",
  fix: WORKSPACES_FIX,
  real,
  plant: (input) => {
    const copy = structuredClone(input);
    delete copy.manifests[0]!.manifest.workspaces;
    return copy;
  },
  check: ({ manifests }) => {
    const workspaces: unknown = manifests[0]?.manifest.workspaces;
    return Array.isArray(workspaces) && workspaces.length > 0 ? [] : [`package.json lists no workspaces (${JSON.stringify(workspaces)}). Fix: ${WORKSPACES_FIX}`];
  },
};

const EXACT_FIX = "Pin the version bun.lock resolved, as X.Y.Z, an npm: alias of X.Y.Z or a workspace:* link, never a range.";
export const exactVersions: Guard<Toolchain> = {
  name: "every manifest names exact versions",
  fix: EXACT_FIX,
  real,
  plant: (input) => withRootDev(input, "left-pad", "^1.3.0"),
  check: ({ manifests }) => {
    const workspaces = manifests[0]?.manifest.workspaces?.length ?? 0;
    return [
      ...(manifests.length > workspaces ? [] : [`Only ${manifests.length} manifests were read, no more than the root's ${workspaces} workspaces, so the .github tools went unread. Fix: ${EXACT_FIX}`]),
      ...manifests.flatMap(({ path, manifest }) => SECTIONS.flatMap((section) =>
        Object.entries(manifest[section] ?? {})
          .filter(([, spec]) => spec !== "workspace:*" && !EXACT.test(spec.replace(/^npm:(@[^@/]+\/)?[^@]+@/, "")))
          .map(([name, spec]) => `${path} ${section} ${name}: ${spec} is not exact. Fix: ${EXACT_FIX}`))),
    ];
  },
};

const BUN_FIX = "Name the Bun version of packageManager in package.json as the bun-version default of .github/actions/setup-ci/action.yml, in every workflow's bun-version pin and on the \"- Bun X.Y.Z\" line of CONTRIBUTING.md.";
export const oneBunVersion: Guard<Toolchain> = {
  name: "one Bun version in packageManager, the CI setup action, every workflow pin and CONTRIBUTING.md",
  fix: BUN_FIX,
  real,
  plant: (input) => ({ ...input, setupCi: "1.0.0" }),
  check: (input) => {
    const bun = bunOf(input);
    if (bun === undefined || !EXACT.test(bun)) return [`package.json packageManager names no exact Bun version: ${input.manifests[0]?.manifest.packageManager}. Fix: ${BUN_FIX}`];
    const pins = input.workflows.flatMap(({ name, text }) =>
      [...text.matchAll(/bun-version:\s*'?([^'\s]+)'?/g)].map((match) => match[1]!).filter((pin) => !pin.startsWith("${{")).map((pin) => ({ name, pin })));
    const contributing = /^- Bun (\S+?)[,\s]/m.exec(input.contributing)?.[1];
    return [
      ...(pins.length > 0 ? [] : [`No workflow pins a bun-version. Fix: ${BUN_FIX}`]),
      ...(input.setupCi === bun ? [] : [`.github/actions/setup-ci/action.yml bun-version default is ${input.setupCi}, not ${bun}. Fix: ${BUN_FIX}`]),
      ...pins.filter(({ pin }) => pin !== bun).map(({ name, pin }) => `.github/workflows/${name} pins Bun ${pin}, not ${bun}. Fix: ${BUN_FIX}`),
      ...(contributing === bun ? [] : [`CONTRIBUTING.md names Bun ${contributing}, not ${bun}. Fix: ${BUN_FIX}`]),
    ];
  },
};

// bun.lock resolves @types/bun and bun-types together, so the patch level moves with them in its own change; a
// different major.minor means the types describe another Bun.
const TYPES_FIX = "Pin @types/bun to the major.minor of the Bun in packageManager.";
export const typesBunVersion: Guard<Toolchain> = {
  name: "@types/bun is pinned to the same Bun major.minor as packageManager",
  fix: TYPES_FIX,
  real,
  plant: (input) => withRootDev(input, "@types/bun", "0.1.0"),
  check: (input) => {
    const bun = bunOf(input) ?? "";
    const pins = input.manifests.flatMap(({ path, manifest }) => SECTIONS.flatMap((section) => {
      const pin = manifest[section]?.["@types/bun"];
      return pin === undefined ? [] : [{ path, pin }];
    }));
    return [
      ...(pins.length > 0 ? [] : [`No manifest pins @types/bun. Fix: ${TYPES_FIX}`]),
      ...pins.filter(({ pin }) => majorMinor(pin) !== majorMinor(bun)).map(({ path, pin }) => `${path} pins @types/bun ${pin}, not Bun ${majorMinor(bun)}. Fix: ${TYPES_FIX}`),
    ];
  },
};

// A release is installed by the updater of the version before, on the Bun the PC has. Raising this leaves every PC below
// it on its old version until its owner updates Bun: scripts/source-upgrade-probe.ts says what such a PC is told.
const FLOOR_FIX = "Name the oldest Bun Ovis installs, builds and serves on as engines.bun in package.json, as >=X.Y.Z and no newer than packageManager.";
export const bunFloorNamed: Guard<Toolchain> = {
  name: "engines.bun names the oldest Bun a PC may run Ovis on",
  fix: FLOOR_FIX,
  real,
  plant: (input) => {
    const copy = structuredClone(input);
    copy.manifests[0]!.manifest.engines = { bun: ">=99.0.0" };
    return copy;
  },
  check: (input) => {
    const floor = bunFloor(JSON.stringify(input.manifests[0]?.manifest));
    return floor !== null && Bun.semver.order(floor, bunOf(input) ?? "0.0.0") <= 0 ? [] : [`package.json engines.bun is ${input.manifests[0]?.manifest.engines?.bun}, packageManager ${input.manifests[0]?.manifest.packageManager}. Fix: ${FLOOR_FIX}`];
  },
};

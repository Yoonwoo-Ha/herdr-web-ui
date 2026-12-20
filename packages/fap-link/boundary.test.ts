import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const repo = join(import.meta.dir, "..", "..");
/** The web's folder, as the repository's roles name it, so a move of the web changes nothing here. */
const WEB = (JSON.parse(readFileSync(join(repo, "scripts/ratchets/roots.json"), "utf8")) as { web: string }).web;
const LIB_FAP = `${WEB}/lib/fap/`;
const ROOTS = JSON.parse(readFileSync(join(repo, "scripts/ratchets/roots.json"), "utf8")) as { shared: string[] };

function tracked(folder: string): string[] {
  // tracked files and new ones not yet committed (git ignores neither), so a file is checked before it is committed
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", folder], { cwd: repo, stdout: "pipe", stderr: "pipe" });
  if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  return listed.stdout.toString().split("\0").filter((file) => file !== "" && existsSync(join(repo, file)));
}

/**
 * Outside lib/fap the web may import only the native HTTP and stream entries from the SDK.
 * Check comments too, and reject a second import even in a file using that entry point.
 */
function reachesLink(sources: readonly { file: string; code: string }[]): string[] {
  // the app's manifest lists the package as its dependency, and its browser project references the package's: that is
  // how the web may import it at all, and have the import checked
  const allowed = [`${dirname(WEB)}/package.json`, `${dirname(WEB)}/tsconfig.web.json`];
  return sources.filter(({ file, code }) => {
    if (file.startsWith(LIB_FAP) || allowed.includes(file)) return false;
    const rest = code.replace(/(?:@ovis\/sdk\/host|packages\/sdk\/(?:channel|event-source)\.ts)(?=["'`])/g, "");
    return /\/ws\/fap\b|fap-link|@ovis\/sdk|packages\/sdk(?:\/|["'`])/.test(rest);
  }).map(({ file }) => file);
}

describe("the web's way to the agent link", () => {
  it("is lib/fap alone: no other web file names /ws/fap or fap-link, and a planted one is reported", () => {
    // every text file of the web app: its source, its page, its public scripts and service worker
    const web = tracked(dirname(WEB))
      .map((file) => ({ file, code: readFileSync(join(repo, file), "utf8") }))
      .filter(({ code }) => !code.includes("\0"));
    // the scan read the real web: its socket client, and lib/fap naming both
    const scanned = new Map(web.map(({ file, code }) => [file, code]));
    expect(scanned.has(`${WEB}/lib/ws.ts`)).toBe(true);
    expect(/\/ws\/fap/.test(scanned.get(`${LIB_FAP}link.ts`) ?? "")).toBe(true);
    expect(/fap-link/.test(scanned.get(`${LIB_FAP}link.ts`) ?? "")).toBe(true);
    expect(reachesLink(web)).toEqual([]);
    expect(reachesLink([
      { file: `${WEB}/components/AgentPanel.tsx`, code: "const socket = getTransport().openSocket(\"/ws/fap\");\n" },
      { file: `${WEB}/lib/agents.ts`, code: "import type { Link } from \"../../../../packages/fap-link/link.ts\";\n" },
      { file: `${LIB_FAP}support.ts`, code: "import { socketLink } from \"./link.ts\"; // /ws/fap\n" },
      { file: `${WEB}/lib/api.ts`, code: 'import { createHostClient } from "@ovis/sdk/host";' },
      { file: `${WEB}/lib/api.ts`, code: 'import "../../../../packages/sdk/channel.ts"; import "@ovis/sdk/fap";' },
      { file: `${WEB}/lib/more.ts`, code: 'import "@ovis/sdk/host/../index.ts";' },
      { file: `${WEB}/lib/other.ts`, code: 'import "../../../../packages/sdk/channel.ts.extra";' },
      // the SDK reaches the link too: a direct import into the initial entry is reported, by package or path
      { file: `${WEB}/App.tsx`, code: "import { createOvisClient } from \"@ovis/sdk\";\n" },
      { file: `${WEB}/main.tsx`, code: "import { createFapLink } from \"../../../packages/sdk/fap-client.ts\";\n" },
      // the package's folder itself resolves to its index.ts
      { file: `${WEB}/lib/ws.ts`, code: "import { openOvisEvents } from \"../../../../packages/sdk\";\n" },
    ])).toEqual([
      `${WEB}/components/AgentPanel.tsx`, `${WEB}/lib/agents.ts`, `${WEB}/lib/api.ts`, `${WEB}/lib/more.ts`,
      `${WEB}/lib/other.ts`, `${WEB}/App.tsx`, `${WEB}/main.tsx`, `${WEB}/lib/ws.ts`,
    ]);
  });

  it("bundles the web HTTP and socket clients through the native SDK without FAP", async () => {
    const imports = new Set<string>();
    const build = await Bun.build({
      entrypoints: ["lib/api.ts", "lib/eventStream.ts", "lib/ws.ts"].map(file => join(repo, WEB, file)),
      target: "browser",
      plugins: [{
        name: "web-session-imports",
        setup(builder) {
          builder.onLoad({ filter: /.*/ }, ({ path }) => { imports.add(path.split("\\").join("/")); });
        },
      }],
    });
    expect(build.success).toBe(true);
    expect([...imports].some(path => path.endsWith(`/${WEB}/lib/api.ts`))).toBe(true);
    for (const file of ["host.ts", "session-requests.ts", "channel.ts", "event-source.ts"]) {
      expect([...imports].some(path => path.endsWith(`/packages/sdk/${file}`))).toBe(true);
    }
    expect([...imports].filter(path => /\/(?:packages\/fap-link|lib\/fap)\/|\/sdk\/(?:index|agents|fap[^/]*)\.ts$/.test(path))).toEqual([]);
  });

  it("is not re-exported by another package the web may import", () => {
    const others = ROOTS.shared.filter((folder) => folder !== "packages/fap-link" && folder !== "packages/sdk");
    expect(others.length).toBeGreaterThan(0);
    const named = others.flatMap((folder) => tracked(folder)).filter((file) => /fap-link/.test(readFileSync(join(repo, file), "utf8")));
    expect(named).toEqual([]);
  });
});

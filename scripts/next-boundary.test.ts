import { expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { atBase, ratchetBase, renamesSince } from "./ratchets/count-moves.ts";
import { specifiersIn } from "./ratchets/measure.ts";
import { fail, files, importClosure, isTestCode, read, repo, stripComments } from "./source-scan.ts";

/**
 * The new Ovis (next/) takes nothing from the code it replaces, so that code can go in one piece. It imports its own
 * folders, each only what stands here, and packages the root package.json names. The old code may import next/.
 * One thing both clients use: the browser terminal, through the one file that says what the new one needs of it.
 * And one folder reaches over: next/bridge/ gives the client a PC over the account and the relay, and this device's
 * alerts. It may import the packages named here, and of the old web client what is left on the list below.
 * What both clients load stands in next/bridge/lib/: packages and itself, so that it stays as the old client goes. Its
 * tests hold it against the PC and the relay it talks to.
 */
const TERMINAL = "packages/terminal/index.ts", BRIDGE = "next/bridge/", BRIDGE_PACKAGES = ["account", "protocol"], LIB = `${BRIDGE}lib/`, LIB_PACKAGES = [...BRIDGE_PACKAGES, "crypto", "mux", "sdk"];
const MAY_IMPORT: Record<string, readonly string[]> = { protocol: [], agents: ["protocol"], server: ["protocol", "agents"], client: ["protocol"], ways: ["protocol"], demo: ["client", "protocol", "ways"], bridge: ["client", "protocol"] };

/** What the new screens still need of the old web client, types too, which cannot be deleted before this list is empty. */
const OLD = "apps/web/src/", STILL = "scripts/ratchets/next-old-files.json";
const still = JSON.parse(read(STILL)) as string[];

const { dependencies, devDependencies } = JSON.parse(read("package.json")) as Record<"dependencies" | "devDependencies", Record<string, string>>;
const PACKAGES = Object.keys({ ...dependencies, ...devDependencies });

function allowed(file: string, specifier: string): boolean {
  const workspace = /^@ovis\/([^/]+)\//.exec(specifier)?.[1];
  if (workspace) return file.startsWith(LIB) && LIB_PACKAGES.includes(workspace);
  if (!specifier.startsWith(".")) return /^(?:node|bun):/.test(specifier) || PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`));
  const own = file.split("/")[1]!;
  const path = posix.normalize(posix.join(posix.dirname(file), specifier)), [root, folder] = path.split("/");
  if (own === "client" && path === TERMINAL) return true;
  if (file.startsWith(LIB)) {
    if (path.startsWith(LIB) || (root === "packages" && LIB_PACKAGES.includes(folder!))) return true;
    return isTestCode(file) && (/^(?:apps\/(?:host|relay)|scripts)\//.test(path) || still.includes(path) || (path.startsWith(OLD) && isTestCode(path)));
  }
  if (own === "bridge" && root === "packages") return BRIDGE_PACKAGES.includes(folder!);
  if (own === "bridge" && path.startsWith(OLD)) return still.includes(path) || (isTestCode(file) && isTestCode(path));
  return root === "next" && (folder === own || MAY_IMPORT[own]?.includes(folder!) === true);
}

it("next/ imports itself and npm packages, and its bridge alone what is left of the old code", () => {
  const code = files("next/**/*.{ts,tsx,css}").filter((file) => !file.includes("/node_modules/"));
  fail(code.flatMap((file) => specifiersIn(stripComments(read(file))).filter(({ specifier }) => !allowed(file, specifier)).map(({ specifier, line }) => `${file}:${line}: ${specifier}`)),
    "Code in next/ imports nothing from apps/, packages/, scripts/ or server/ but what scripts/next-boundary.test.ts says of each of its folders. Write what it needs in next/, smaller; do not reach over for it:");
});

/** The files of the old web client that `entries` reach among `listed`, and each import of one that is not. */
function reachesOld(entries: readonly string[], listed: readonly string[], source: (file: string) => string | undefined): { needed: string[]; more: string[] } {
  const isOld = (file: string): boolean => file.startsWith(OLD);
  const { reached, offenders } = importClosure(entries, source, (file) => !isOld(file) || listed.includes(file));
  return { needed: reached.filter(isOld), more: offenders };
}

it(`needs no file of the old web client that ${STILL} does not name`, () => {
  // of next/ only the bridge and the terminal can lead there, as the first check holds
  const entries = [TERMINAL, ...files(`${BRIDGE}**/*.{ts,tsx}`).filter((file) => !isTestCode(file))];
  const { needed, more } = reachesOld(entries, still, (file) => (!file.startsWith("next/") || file.startsWith(BRIDGE)) && existsSync(join(repo, file)) ? read(file) : undefined);
  fail(more, `The old web client is about to be deleted, and these imports hold more of it. Put what the new screens need in ${BRIDGE} or a package, and let the old code import it from there:`);
  fail(still.filter((file) => !needed.includes(file)), `The new screens no longer need these: take them out of ${STILL}, so that nothing comes back to them.`);
  expect(still, `${STILL} is sorted, each file once`).toEqual([...new Set(still)].sort());
});

it(`names no file in ${STILL} that it did not name before`, () => {
  const base = ratchetBase(), text = base === null ? null : atBase(base, STILL);
  if (base === null || text === null) return;
  const before = JSON.parse(text) as string[], renames = renamesSince(base);
  fail(still.filter((file) => !before.includes(renames.get(file) ?? file)), `${STILL} may only become shorter. Put what the new screens need in ${BRIDGE} or a package instead:`);
});

it("follows a type, an import() and a package back to the old web client, and stops at the bridge", () => {
  const code: Record<string, string> = {
    [`${BRIDGE}main.ts`]: 'import type { A } from "../../apps/web/src/lib/a.ts";\nimport { b } from "./b.ts";\nimport { p } from "../../packages/p.ts";',
    [`${BRIDGE}b.ts`]: 'export const b = () => import("../../apps/web/src/lib/late.ts");',
    "packages/p.ts": 'export { c as p } from "../apps/web/src/lib/c.ts";',
    [`${OLD}lib/a.ts`]: 'import { d } from "./d.ts";\nexport type A = typeof d;',
  };
  const of = (...listed: string[]) => reachesOld([`${BRIDGE}main.ts`], listed.map((name) => `${OLD}lib/${name}.ts`), (file) => code[file]);
  expect(of("a", "gone")).toEqual({ needed: [`${OLD}lib/a.ts`], more: [`${OLD}lib/a.ts:1: ./d.ts (${OLD}lib/d.ts)`, `${BRIDGE}b.ts:1: ../../apps/web/src/lib/late.ts (${OLD}lib/late.ts)`, `packages/p.ts:1: ../apps/web/src/lib/c.ts (${OLD}lib/c.ts)`] });
  expect(of("a", "c", "d", "late")).toEqual({ needed: ["a", "d", "late", "c"].map((name) => `${OLD}lib/${name}.ts`), more: [] });
});

/**
 * A line of the client that asks a PC, opens something of it or names a screen past next/client/way.ts.
 */
const passes = (code: string): string[] => code.split("\n").filter((line, i, all) =>
  /\bnew (?:\w+\.)?(?:WebSocket|EventSource|XMLHttpRequest)\b|\b(?:window|globalThis|self)\.fetch\b|\bsendBeacon\b/.test(line)
  || /[`"']\/next\b/.test(line)
  || /(?<![.\w#"'|])fetch\b(?!["':])/.test(line) && !all.some((other) => /^import \{(?:[^}]*,)? fetch(?:,[^}]*)? \} from "[./]+\/way\.ts";$/.test(other)));

/** What fetches the files of the client itself, from whoever hands out the page and never from a PC: it may do that, and nothing else of all this. */
const OWN_FILES = "next/client/bring.ts", OWN_FETCH = "const answer = await fetch(path);";

// a part that boot.ts of the hosted shell imports runs it before the way is handed in: way.ts, run by then, would keep the browser's own
it("what brings a part of the client imports nothing, so that no way is chosen before it is handed in", () => {
  expect(specifiersIn(stripComments(read(OWN_FILES)))).toEqual([]);
});

it("the client of next/ reaches a PC by next/client/way.ts alone, so that the phone apps can hand in their own way", () => {
  const code = files("next/client/**/*.{ts,tsx}").filter((file) => file !== "next/client/way.ts" && !/\.test\.ts$|\/node_modules\/|vite\.config\.ts$/.test(file));
  fail(code.flatMap((file) => passes(stripComments(read(file))).filter((line) => file !== OWN_FILES || line.trim() !== OWN_FETCH).map((line) => `${file}: ${line.trim()}`)),
    "Import `fetch`, `openSocket` and the rest from next/client/way.ts, and begin the address of a screen with its HOME:");
  const past = ["void fetch(url);", "const ask = fetch;", "new WebSocket(url);", "new window.WebSocket(url);", "window.fetch(url);", 'go("/next/");', "go(`/next${address}/pane/${pane}`);", `a[href^='/next/']`];
  expect(passes([...past, "this.fetch(url);"].join("\n"))).toEqual(past);
  expect(passes('import { fetch as ask, HOME } from "./way.ts";\nvoid fetch(url);')).toContain("void fetch(url);");
  expect(passes('import { fetch, HOME } from "./way.ts";\nvoid fetch(url);')).toEqual([]);
});

it("tells an import that stays from one that reaches over", () => {
  const from = (specifier: string) => allowed("next/server/list.ts", specifier);
  expect(["./ask.ts", "../protocol/v1.ts", "../agents/index.ts", "node:net", "zod/mini"].map(from)).toEqual([true, true, true, true, true]);
  expect(["../../packages/protocol/protocol.ts", "../../apps/host/index.ts", "../client/main.tsx", "@ovis/protocol", "zodiac"].map(from)).toEqual([false, false, false, false, false]);
  expect(allowed("next/protocol/v1.ts", "../server/list.ts")).toBe(false);
  expect(["next/client/terminal/box.tsx", "next/server/list.ts"].map((file) => allowed(file, posix.relative(posix.dirname(file), TERMINAL)))).toEqual([true, false]);
  expect(allowed("next/client/terminal/box.tsx", "../../../packages/terminal/touchFling.ts")).toBe(false);
  // The demo hands the client the ways' scripted PCs. Neither the server nor the real bridge belongs there.
  const demo = (specifier: string) => allowed("next/demo/visit.ts", specifier);
  expect(["../client/way.ts", "../protocol/v1.ts", "../ways/server.ts"].map(demo)).toEqual([true, true, true]);
  expect(["../server/index.ts", "../bridge/served.ts", "../../apps/web/src/App.tsx"].map(demo)).toEqual([false, false, false]);
  // the bridge alone reaches over, and nothing of next/ reaches it
  const bridge = (specifier: string) => allowed(`${BRIDGE}pcs.ts`, specifier);
  expect(["../client/way.ts", "../protocol/v1.ts", "../../packages/account/store.ts"].map(bridge)).toEqual([true, true, true]);
  expect(["../server/list.ts", "../../packages/terminal/index.ts", "../../packages/hc/snapshot.ts", "../../apps/web/src/App.tsx", "../../apps/web/src/lib/test-helpers.ts", "../../apps/host/index.ts", "../../scripts/next-shell-build.ts"].map(bridge)).toEqual(Array(7).fill(false));
  expect(allowed(`${BRIDGE}pcs.test.ts`, "../../apps/web/src/lib/test-helpers.ts")).toBe(true);
  expect(["next/client/main.tsx", "next/server/list.ts"].map((file) => allowed(file, "../bridge/pcs.ts"))).toEqual([false, false]);
  // what both clients load knows neither of them, nor the rest of the bridge
  const lib = (specifier: string) => allowed(`${LIB}relay/transport.ts`, specifier);
  expect(["./channel.ts", "../phone.ts", "../../../../packages/mux/relay-mux.ts", "@ovis/sdk/host"].map(lib)).toEqual([true, true, true, true]);
  expect(["../../../../apps/web/src/lib/newScreens.ts", "../../pcs.ts", "../../../client/way.ts", "../../../protocol/v1.ts", "../../../../packages/terminal/index.ts", "../../../../apps/host/relay/session.ts", "@ovis/hc/snapshot"].map(lib)).toEqual(Array(7).fill(false));
  expect([bridge("@ovis/sdk/host"), from("@ovis/sdk/host")]).toEqual([false, false]);
  expect(["../../../../apps/host/relay/session.ts", "../../../../apps/relay/bun.ts", "../../../../apps/web/src/App.tsx", "../../pcs.ts"].map((specifier) => allowed(`${LIB}relay/transport.test.ts`, specifier))).toEqual([true, true, false, false]);
});

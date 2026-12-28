import { expect, it } from "bun:test";
import { posix } from "node:path";
import { specifiersIn } from "./ratchets/measure.ts";
import { fail, files, isTestCode, read, stripComments } from "./source-scan.ts";

/**
 * The client (next/) imports its own folders, each only what stands here, and packages the root package.json names. Of the
 * rest it takes the browser terminal, through the one file that says what it needs of it. And one folder reaches over:
 * next/bridge/ gives the client a PC over the account and the relay, and this device's alerts, out of the packages named
 * here. What the first page and the screens both load stands in next/bridge/lib/: packages and itself. Its
 * tests hold it against the PC and the relay it talks to.
 */
const TERMINAL = "packages/terminal/index.ts", BRIDGE = "next/bridge/", BRIDGE_PACKAGES = ["account", "protocol"], LIB = `${BRIDGE}lib/`, LIB_PACKAGES = [...BRIDGE_PACKAGES, "crypto", "mux", "sdk"];
const MAY_IMPORT: Record<string, readonly string[]> = { protocol: [], agents: ["protocol"], server: ["protocol", "agents"], client: ["protocol"], ways: ["protocol"], demo: ["client", "protocol", "ways"], bridge: ["client", "protocol"] };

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
    return isTestCode(file) && /^(?:apps\/(?:host|relay)|scripts)\//.test(path);
  }
  if (own === "bridge" && root === "packages") return BRIDGE_PACKAGES.includes(folder!);
  // what builds the pages is no part of them
  if (own === "bridge" && file.endsWith("vite.config.ts") && root === "scripts") return true;
  return root === "next" && (folder === own || MAY_IMPORT[own]?.includes(folder!) === true);
}

it("next/ imports itself and npm packages, and its bridge alone the packages", () => {
  const code = files("next/**/*.{ts,tsx,css}").filter((file) => !file.includes("/node_modules/"));
  fail(code.flatMap((file) => specifiersIn(stripComments(read(file))).filter(({ specifier }) => !allowed(file, specifier)).map(({ specifier, line }) => `${file}:${line}: ${specifier}`)),
    "Code in next/ imports nothing from apps/, packages/, scripts/ or server/ but what scripts/next-boundary.test.ts says of each of its folders. Write what it needs in next/, smaller; do not reach over for it:");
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
  expect(["../server/list.ts", "../../packages/terminal/index.ts", "../../packages/hc/snapshot.ts", "../../apps/host/index.ts", "../../scripts/next-shell-build.ts"].map(bridge)).toEqual(Array(5).fill(false));
  expect(["shell.vite.config.ts", "pcs.ts"].map((file) => allowed(`${BRIDGE}${file}`, "../../scripts/shell-build.ts"))).toEqual([true, false]);
  expect(["next/client/main.tsx", "next/server/list.ts"].map((file) => allowed(file, "../bridge/pcs.ts"))).toEqual([false, false]);
  // what the first page and the screens both load knows neither of them, nor the rest of the bridge
  const lib = (specifier: string) => allowed(`${LIB}relay/transport.ts`, specifier);
  expect(["./channel.ts", "../phone.ts", "../../../../packages/mux/relay-mux.ts", "@ovis/sdk/host"].map(lib)).toEqual([true, true, true, true]);
  expect(["../../pcs.ts", "../../../client/way.ts", "../../../protocol/v1.ts", "../../../../packages/terminal/index.ts", "../../../../apps/host/relay/session.ts", "@ovis/hc/snapshot"].map(lib)).toEqual(Array(6).fill(false));
  expect([bridge("@ovis/sdk/host"), from("@ovis/sdk/host")]).toEqual([false, false]);
  expect(["../../../../apps/host/relay/session.ts", "../../../../apps/relay/bun.ts", "../../pcs.ts"].map((specifier) => allowed(`${LIB}relay/transport.test.ts`, specifier))).toEqual([true, true, false]);
});

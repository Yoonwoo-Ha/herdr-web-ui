import { DECLARATION_BUILD, TSC, TYPECHECK_PROJECTS, tscEnv } from "./declarations.ts";
import { pcRowOffenders } from "./pc-row-convention.ts";

export {};

const env = tscEnv();

const run = async (args: string[]): Promise<number> =>
  Bun.spawn([...TSC, ...args], { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;

// One composite project per environment, built with `tsc -b` into .tsbuild/ (tsconfig.build.json lists them). The
// browser code (apps/web/tsconfig.web.json) has no Bun or Node types: what runs in a browser must not call them; its
// ES2024.Promise is Promise.withResolvers, which apps/web/src/lib/builtins.ts fills in where Safari lacks it. The
// server (tsconfig.server.json) and the terminal screen (apps/tui/tsconfig.json) have no DOM library: what runs on Bun
// must not use document or window. A package file is checked once per environment that imports it: each package has a
// project per environment it runs in, <package>/tsconfig.web.json and tsconfig.bun.json (packages/hc runs on Bun alone,
// packages/account in the browser alone), and an app reaches a package only through its environment's project. A file
// that cannot run in the browser stays out of its package's web project (protocol's four Node-only files), so a browser
// import of it is refused (TS6307). A Cloudflare Worker (apps/telemetry, apps/push-relay, the relay's worker.ts) runs
// in neither: its project has the WebWorker library and no Bun or Node types, so it can use neither Bun nor document,
// and reaches packages through their web projects. The relay's self-hosted server (apps/relay/tsconfig.bun.json) runs
// on Bun over the same room files as its Worker (apps/relay/tsconfig.worker.json). Neither is named tsconfig.json: the
// deploy wrapper (scripts/with-relay-build-layout.ts) copies apps/relay one directory down, where a tsconfig.json's
// relative paths would point outside the checkout, and scripts/relay-deploy-fingerprint.ts hashes that file. The command
// line (apps/cli/tsconfig.json) runs on Bun but reaches the browser's packages/account through its plugin: it has both
// the DOM and Bun's types, as tsconfig.json does, and reads the server, the terminal screen and account through their
// projects (the terminal screen's own project keeps the four plugin files it starts).
// The build starts with the vendor boundary, so importing it does not recheck upstream sources with the application's
// noUncheckedIndexedAccess policy. Declarations only: the vendor's own config emits JavaScript, and the build cache
// (scripts/build-cache.ts) accepts nothing but declarations in its dist/.
const declCode = await run(DECLARATION_BUILD);
if (declCode !== 0) process.exit(declCode);

// The tests, fixtures, fakes and test helpers of every root run on Bun beside the DOM, and reach into the code under
// test, so tsconfig.json checks them with the sources (a built declaration drops a private member's type).
// tsconfig.tools.json checks the scripts and the command line's tests, and reads the command line's and the terminal
// screen's sources through their built declarations (apps/cli/tsconfig.json and apps/tui/tsconfig.json check them).
// tsconfig.json cannot read them so: a declaration-only reference would turn the server's sources its tests read into
// declarations too. So apps/cli/plugin-port.ts, which a server test reaches through scripts/quiet-port.ts, is checked
// there as well as in the terminal screen's project. Each keeps
// what it learned in .tsbuild/, so a run after a small change rechecks only what the change can reach.
// Both projects are read-only (--noEmit) with disjoint .tsbuildinfo files, so they run in parallel once declarations are built.
const projectCodes = await Promise.all(
  TYPECHECK_PROJECTS.map(([project, name]) =>
    run(["-p", project, "--noEmit", "--incremental", "--tsBuildInfoFile", `.tsbuild/${name}.tsbuildinfo`]),
  ),
);
const failedCode = projectCodes.find((code) => code !== 0);
if (failedCode !== undefined) process.exit(failedCode);

// The PC row rule asks the type checker about every PC surface (scripts/pc-row-convention.ts): it runs here, once the
// types are known to be sound, and not as a unit test, where its few seconds of type work raced a test's time limit
// on a busy runner. Its fixture tests stay in scripts/conventions.test.ts. It builds its own program (the native tsc
// above cannot lend it one), about 6 s, so `bun run check` (and CI, which runs it) asks for it; a bare typecheck says
// it was left out.
if (process.env["OVIS_PC_ROW_RULE"] !== "1") {
  console.log("PC-row rule: run by bun run check");
  process.exit(0);
}
const offenders = pcRowOffenders();
if (offenders.length > 0) {
  console.error([
    "Render pcRow's word, dot and open result in components; do not word Machine.state or interpret PcStatus. Use pcOpenability instead of inspecting MyPc.accountOpen directly.",
    ...offenders,
  ].join("\n"));
  process.exit(1);
}

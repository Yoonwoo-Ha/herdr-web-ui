import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isReleaseFolder } from "../apps/host/platform/update-state.ts";
import { DEFAULT_PORT } from "../packages/protocol/protocol.ts";
import { REFUSED, typecheckAnswer } from "./bun-floor.ts";
import { BUN_CHECK, DECLARATION_BUILD, TYPECHECK_PROJECTS } from "./declarations.ts";
import { pcRowOffenders } from "./pc-row-convention.ts";

export {};

const checkout = join(import.meta.dir, "..");
const asked = process.env["OVIS_PC_ROW_RULE"] === "1";
const answer = typecheckAnswer({ root: checkout, manifest: readFileSync(join(checkout, "package.json"), "utf8"), have: Bun.version, asked });
// The one step of an update in which the updater of the version before runs this version's code, while that version still
// serves, and shows what it says when it stops: so what this version's server would refuse to start for is said here
if (answer?.code !== REFUSED && !asked && isReleaseFolder(checkout)) {
  const { coreTooOld } = await import("../apps/host/herdr-core/start-check.ts");
  const refusal = await coreTooOld({ stateDir: join(checkout, "../../.."), port: Number(process.env["PORT"] || DEFAULT_PORT) });
  if (refusal !== null) {
    console.error(refusal);
    process.exit(REFUSED);
  }
}
if (answer !== null) {
  (answer.code === 0 ? console.log : console.error)(answer.line);
  process.exit(answer.code);
}

const run = async (args: readonly string[]): Promise<number> =>
  Bun.spawn([...BUN_CHECK, ...args], { stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;

// One composite project per environment, checked with `bun check -b` (tsconfig.build.json lists them). The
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
// The vendor boundary (packages/crypto/vendor/paseo-e2ee) keeps its own config so importing it does not recheck upstream
// sources with the application's noUncheckedIndexedAccess policy. `bun check` reads referenced projects directly from
// source and never emits JavaScript or .d.ts files (only .bun-check.tsbuildinfo caches in .tsbuild/ and vendor dist/,
// which scripts/build-cache.ts accepts).
//
// The tests, fixtures, fakes and test helpers of every root run on Bun beside the DOM, and reach into the code under
// test, so tsconfig.json checks them with the sources. tsconfig.tools.json checks the scripts and the command line's
// tests, and reads the command line's and the terminal screen's sources through their projects. formal/tsconfig.json
// checks the TLA-ts formal models in formal/. Each keeps what it learned in disjoint .tsbuild/*.bun-check.tsbuildinfo
// files, so all checks run in parallel.
const codes = await Promise.all([
  run(DECLARATION_BUILD),
  ...TYPECHECK_PROJECTS.map(([project, name]) =>
    run(["-p", project, "--incremental", "--tsBuildInfoFile", `.tsbuild/${name}.tsbuildinfo`]),
  ),
]);
const failedCode = codes.find((code) => code !== 0);
if (failedCode !== undefined) process.exit(failedCode);

// The PC row rule asks the type checker about every PC surface (scripts/pc-row-convention.ts): it runs here, once the
// types are known to be sound, and not as a unit test, where its few seconds of type work raced a test's time limit
// on a busy runner. Its fixture tests stay in scripts/conventions.test.ts. It builds its own program via the TS 7.1
// programmatic API (`bun check` above cannot lend it one), about 2 s, so `bun run check` (and CI, which runs it) asks
// for it; a bare typecheck says it was left out.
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

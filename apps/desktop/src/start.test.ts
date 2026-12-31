import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appMark, type Places, placesOf, runtimeMark } from "../../cli/setup/places.ts";
import "./electron.test-helpers.ts";
import type { Carries } from "./ovis.ts";
import { isPress, type View } from "./view.ts";

const { find } = await import("./ovis.ts"), { Start } = await import("./start.ts"), { HOSTED } = await import("./pages.ts");
const root = mkdtempSync(join(tmpdir(), "ovis-start-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let server: ReturnType<typeof Bun.serve>;
beforeEach(() => { server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ ok: true, bridge_protocol: 1 }) }); });
afterEach(() => server.stop(true));
const at = (): string => `http://127.0.0.1:${server.port}`;

/** The server that an app carries, as far as the app itself is concerned: it reads what is asked and says how it went. */
const SETUP = (says: readonly object[]): string => `#!/bin/sh\necho "$*" >> "$HOME/asked"\ncat >> "$HOME/asked"\n${says.map((line) => `echo '${JSON.stringify(line)}'`).join("\n")}\n${says.some((line) => "failed" in line) ? "exit 1\n" : ""}`;
function pc(says: readonly object[] = []): { places: Places; folder: string; carries: Carries; env: Record<string, string>; seen: (View | [string, boolean, string | undefined])[]; start: InstanceType<typeof Start> } {
  const home = join(root, String(Math.random()).slice(2)), folder = join(home, ".config", "Ovis"), carried = join(home, "carried"), env = { HOME: home, PATH: "/usr/bin:/bin" }, places = placesOf(env, "linux");
  mkdirSync(join(carried, "release"), { recursive: true });
  writeFileSync(join(carried, "release", "server.zst"), Bun.zstdCompressSync(SETUP(says)));
  const carries = { folder: carried, version: "0.6.0", server: "server.zst", key: "own" }, seen: (View | [string, boolean, string | undefined])[] = [];
  return { places, folder, carries, env, seen, start: new Start(places, folder, carries, env, { view: (view) => { seen.push(view); }, ovis: (url, here, place) => { seen.push([url, here, place]); }, log: () => {}, showLog: () => {} }) };
}
/** An Ovis that is installed, and runs. */
function installs(places: Places, { version = "0.6.0", byApp = false } = {}): void {
  mkdirSync(join(places.ovis, "bin"), { recursive: true });
  writeFileSync(join(places.ovis, "bin", "ovis-server"), `#!/bin/sh\necho "running ${at()} (pid 1)"\n`);
  chmodSync(join(places.ovis, "bin", "ovis-server"), 0o755);
  writeFileSync(join(places.ovis, "bin", "ovis-server.json"), JSON.stringify({ version }));
  writeFileSync(runtimeMark(places), "herdr-core\n");
  if (byApp) writeFileSync(appMark(places), "");
}
function wasUsed(folder: string): void { mkdirSync(join(folder, "server"), { recursive: true }); writeFileSync(join(folder, "server", "devices.json"), '{"devices":[{}]}'); }
const is = (seen: readonly unknown[]): unknown[] => seen.map((one) => Array.isArray(one) ? one : (one as View).is === "works" ? `works ${(one as { step: string | null }).step}` : (one as View).is);
const DONE = (): object[] => [{ begins: "core" }, { begins: "ovis" }, { begins: "start" }, { done: { url: at(), version: "0.6.0", signIn: null } }];

it("opens the Ovis of this PC as it is, whoever installed it, and asks nothing", async () => {
  for (const which of [{ version: "0.5.0" }, { version: "0.6.0", byApp: true }, { version: "0.7.0", byApp: true }]) {
    const { places, seen, start, env } = pc();
    installs(places, which);
    await start.begin();
    expect([is(seen), existsSync(join(env["HOME"]!, "asked"))]).toEqual([["opening", [at(), true, undefined]], false]);
  }
});

it("asks where there is none, sets one up here with what somebody said of the counts, and leads to new work", async () => {
  const { seen, start, env, carries, folder, places } = pc(DONE());
  usesPort(places, 9);
  await start.begin();
  expect(seen.splice(0).at(-1)).toEqual({ is: "where", here: true });
  start.press({ press: "here", counts: false });
  await start.begin();
  expect(is(seen)).toEqual(["works null", "works core", "works ovis", "works start", "ready"]);
  const [words, asked] = readFileSync(join(env["HOME"]!, "asked"), "utf8").split("\n");
  expect([words, JSON.parse(asked!)]).toEqual(["setup install", { carried: carries.folder, version: "0.6.0", publicKey: "own", counts: false }]);
  // what it ran for that is gone again
  expect(existsSync(join(folder, "setup"))).toBe(false);
  start.press({ press: "begin", phone: false });
  start.press({ press: "begin", phone: true });
  expect(seen.slice(-2)).toEqual([[at(), true, "/new"], [at(), true, "/settings/devices"]]);
});

it("brings an older one of its own up to what it carries, and opens that as it was where this fails", async () => {
  const good = pc(DONE()), bad = pc([{ failed: "The disk is full" }]);
  for (const { places } of [good, bad]) installs(places, { version: "0.5.19", byApp: true });
  await good.start.begin();
  await bad.start.begin();
  expect([is(good.seen).slice(-2), is(bad.seen)]).toEqual([["works start", [at(), true, undefined]], ["works null", "opening", [at(), true, undefined]]]);
});

it("goes on with what a former app had, and says what came along", async () => {
  const { seen, start, folder, env } = pc(DONE());
  wasUsed(folder);
  await start.begin();
  expect(seen.at(-1)).toEqual({ is: "moved", devices: true, account: false });
  expect(JSON.parse(readFileSync(join(env["HOME"]!, "asked"), "utf8").split("\n")[1]!).takes).toBe(folder);
});

it("asks which of two to keep, and never again", async () => {
  const { seen, start, folder, places, carries } = pc();
  wasUsed(folder);
  installs(places, { version: "0.5.19" });
  await start.begin();
  expect(seen).toEqual([{ is: "which", app: expect.objectContaining({ devices: 1, account: false }), installed: { devices: 0, account: false, version: "0.5.19" } }]);
  start.press({ press: "keep", which: "installed" });
  await start.begin();
  expect([is(seen).at(-1), find(places, folder, carries).is]).toEqual([[at(), true, undefined], "here"]);
});

it("says why it could not be set up, with the herdr-core that is too old, and tries the same again", async () => {
  const { seen, start, env } = pc([{ failed: "Found herdr-core 0.0.9.", code: "core_old", found: "0.0.9" }]);
  start.press({ press: "here", counts: true });
  await start.begin();
  expect(seen.at(-1)).toEqual({ is: "failed", of: "notSetUp", why: "Found herdr-core 0.0.9.", coreOld: "0.0.9" });
  start.press({ press: "again" });
  await start.begin();
  expect(readFileSync(join(env["HOME"]!, "asked"), "utf8").match(/"counts":true/g)).toHaveLength(2);
});

it("opens the page of an account for whoever has theirs on another PC, from then on", async () => {
  const { seen, start, folder, places, env, carries } = pc();
  start.press({ press: "elsewhere" });
  await start.begin();
  const next: unknown[] = [];
  await new Start(places, folder, carries, env, { view: (view) => next.push(view), ovis: (...said) => next.push(said.slice(0, 2)), log: () => {}, showLog: () => {} }).begin();
  expect([seen.at(-1), next]).toEqual([[HOSTED, false, undefined], [[HOSTED, false]]]);
});

it("takes only those presses from its page that it has", () => {
  for (const good of [{ press: "here", counts: true }, { press: "keep", which: "app" }, { press: "begin", phone: false }, { press: "again" }, { press: "elsewhere" }, { press: "log" }]) expect(isPress(good)).toBe(true);
  for (const bad of [null, "here", {}, { press: "here" }, { press: "keep", which: "none" }, { press: "remove" }]) expect(isPress(bad)).toBe(false);
});

it("opens one that runs here though none is installed, as from a checkout, at the port that the settings name", async () => {
  const { seen, start, places } = pc();
  usesPort(places, server.port!);
  await start.begin();
  expect(is(seen)).toEqual(["opening", [at(), true, undefined]]);
});

function usesPort(places: Places, port: number): void { mkdirSync(places.settings, { recursive: true }); writeFileSync(join(places.settings, "env"), `PORT=${port}\n`); }

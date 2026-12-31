import { afterAll, beforeAll, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPair, releaseFile, SERVER_PLATFORMS, signManifest, writeManifest } from "../../../scripts/server-manifest.ts";
import { release, SOURCES } from "../../../scripts/server-release.test-helpers.ts";
import { CoreTooOld } from "./core.ts";
import { formerApp } from "./former.ts";
import { setUp, type SetUp } from "./install.ts";
import { appMark, installedIn, type Places, placesOf, runtimeMark } from "./places.ts";
import { takeOff } from "./remove.ts";
import { runIn, unitFile } from "./service.ts";

const root = mkdtempSync(join(tmpdir(), "ovis-set-up-")), keys = generateKeyPair();
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Does what the server does for `plugin start`, `stop` and `status`, and writes down that it was asked. */
const SERVER = (version: string): string => `#!/bin/sh
echo "${version} $2" >> "$HOME/told"
case "$2" in
  start) mkdir -p "$HERDR_PLUGIN_STATE_DIR"; echo ${version} > "$HERDR_PLUGIN_STATE_DIR/on" ;;
  stop) rm -f "$HERDR_PLUGIN_STATE_DIR/on" ;;
  status) if [ -f "$HERDR_PLUGIN_STATE_DIR/on" ]; then echo "running http://127.0.0.1:9 (pid 1)"; else echo "down http://127.0.0.1:9"; fi ;;
esac
`;
/** What an app carries of `version`, for each system. */
function carries(version: string): string {
  const carried = join(root, `carried-${version}`), made = release(join(root, `made-${version}`), version, keys.privateKeyPem);
  for (const platform of SERVER_PLATFORMS) writeFileSync(join(made, releaseFile(platform)), SERVER(version));
  writeManifest(made, { version, sources: SOURCES });
  signManifest(made, keys.privateKeyPem);
  mkdirSync(join(carried, "release"), { recursive: true });
  for (const name of new Bun.Glob("*").scanSync(made)) {
    const bytes = readFileSync(join(made, name));
    // the programs are packed, as in an app
    if (name.startsWith("ovis-server-")) writeFileSync(join(carried, "release", `${name}.zst`), Bun.zstdCompressSync(bytes)); else writeFileSync(join(carried, "release", name), bytes);
  }
  return carried;
}
let old = "", now = "";
beforeAll(() => { old = carries("0.6.0"); now = carries("0.7.0"); });

/** A PC with a herdr-core of `core`, whose system service says no to all, or takes all. */
function pc(core = "0.1.23", hasServices = false): { places: Places; env: Record<string, string> } {
  const home = join(root, String(Math.random()).slice(2)), bin = join(home, "tools");
  mkdirSync(bin, { recursive: true });
  for (const [name, text] of [["herdr-core", `echo "hc ${core}"`], ["systemctl", hasServices ? `echo "$*" >> "$HOME/services"` : "exit 1"], ["launchctl", hasServices ? `echo "$*" >> "$HOME/services"` : "exit 1"]] as const) { writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`); chmodSync(join(bin, name), 0o755); }
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, SHELL: "/bin/sh" };
  return { places: placesOf(env, "linux"), env };
}
const told = ({ home }: Places): string[] => existsSync(join(home, "told")) ? readFileSync(join(home, "told"), "utf8").trim().split("\n").filter((line) => !line.endsWith("status")) : [];
const settings = (places: Places): Record<string, string> => Object.fromEntries(readFileSync(join(places.settings, "env"), "utf8").trim().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).replace(/^(["'])(.*)\1$/, "$2")]));
const sets = (on: { places: Places; env: Record<string, string> }, carried: string, more: Partial<SetUp> = {}) => setUp({ ...on, carried, version: carried.slice(carried.lastIndexOf("-") + 1), publicKey: keys.publicKey, system: runIn(on.env), ...more });

it("sets Ovis up on a PC with none, starts it, and says each step and why it does not start at sign-in", async () => {
  const on = pc(), steps: string[] = [];
  expect(await sets(on, old, { begins: (step) => steps.push(step) })).toEqual({ url: "http://127.0.0.1:9", version: "0.6.0", signIn: expect.stringContaining("systemd") });
  expect([steps, told(on.places)]).toEqual([["core", "ovis", "start"], ["0.6.0 start"]]);
  expect(installedIn(on.places)).toMatchObject({ version: "0.6.0", onCore: true, byApp: true });
  expect(settings(on.places)).toEqual({ OVIS_HC_BIN: join(on.places.home, "tools", "herdr-core"), OVIS_FIRST_RUNTIME: "herdr-core" });
});

it("tells the system nothing of an Ovis in a borrowed home folder, whose name there is that of somebody's own", async () => {
  const on = pc("0.1.23", true), { signIn } = await setUp({ ...on, carried: old, version: "0.6.0", publicKey: keys.publicKey });
  expect(signIn).toContain("not the home folder");
  expect(takeOff(on.places, on.env)).toBe(true);
  expect(existsSync(join(on.places.home, "services"))).toBe(false);
});

it("changes nothing where the same one is set up again, and takes a newer one over the older", async () => {
  const on = pc();
  await sets(on, old);
  await sets(on, old);
  expect(told(on.places)).toEqual(["0.6.0 start"]);
  expect((await sets(on, now)).version).toBe("0.7.0");
  // the newer one ends it, once that is in its place
  expect(told(on.places)).toEqual(["0.6.0 start", "0.7.0 stop", "0.7.0 start"]);
  // an app that is older than what the PC has by now
  expect((await sets(on, old)).version).toBe("0.7.0");
});

it("takes no release that somebody else has signed, and leaves the PC with what it had", async () => {
  const on = pc();
  await sets(on, old);
  await expect(sets(on, now, { publicKey: generateKeyPair().publicKey })).rejects.toThrow();
  expect([installedIn(on.places)?.version, told(on.places)]).toEqual(["0.6.0", ["0.6.0 start"]]);
});

it("says which herdr-core is too old, and touches neither that nor anything else", async () => {
  const on = pc("0.0.9"), failed = await sets(on, old).catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(CoreTooOld);
  expect((failed as CoreTooOld).found).toBe("0.0.9");
  expect([installedIn(on.places), existsSync(on.places.settings)]).toEqual([null, false]);
});

it("goes on with the state of a former app where it stands, at the address that it had", async () => {
  const on = pc(), app = join(on.places.home, ".config", "Ovis"), state = join(app, "server");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "devices.json"), '{"devices":[{}]}');
  writeFileSync(join(app, "desktop.json"), '{"port":44771}');
  writeFileSync(join(app, "core-session"), "ovis\n");
  await sets(on, old, { takes: formerApp(app)! });
  expect(settings(on.places)).toMatchObject({ OVIS_STATE_DIR: state, HC_SESSION: "ovis" });
  expect([readFileSync(join(state, "plugin-port"), "utf8"), readFileSync(join(state, "devices.json"), "utf8"), formerApp(app)]).toEqual(["44771\n", '{"devices":[{}]}', null]);
});

it("leaves one that somebody installed theirs: it says so nowhere and does not take it off", async () => {
  const on = pc();
  await sets(on, old);
  rmSync(appMark(on.places));
  await sets(on, now);
  expect([installedIn(on.places)!.byApp, takeOff(on.places, on.env), installedIn(on.places)!.version]).toEqual([false, false, "0.7.0"]);
});

it("takes its own off again with its start at sign-in and its command, and leaves settings and state", async () => {
  const on = pc("0.1.23", true), { places, env } = on;
  expect((await sets(on, old)).signIn).toBeNull();
  expect(existsSync(unitFile(places, env))).toBe(true);
  writeFileSync(join(places.settings, "devices.json"), "{}");
  expect(takeOff(places, env, runIn(env))).toBe(true);
  expect(told(places).at(-1)).toBe("0.6.0 stop");
  expect([places.ovis, unitFile(places, env), join(places.home, ".local", "bin", "ovis"), runtimeMark(places)].map((path) => existsSync(path))).toEqual([false, false, false, false]);
  expect([join(places.settings, "devices.json"), join(places.settings, "env"), places.state].map((path) => existsSync(path))).toEqual([true, true, true]);
});

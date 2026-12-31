import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { formerApp, leftoverServer, markTaken } from "./former.ts";
import { appMark, commandEnv, compareReleases, installedIn, isOwnHome, type Places, placesOf, readStatus, runtimeMark, stateOf } from "./places.ts";

const root = mkdtempSync(join(tmpdir(), "ovis-places-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const pc = (): Places => { const home = join(root, String(Math.random()).slice(2)); mkdirSync(home); return placesOf({ HOME: home }, "linux"); };
const put = (file: string, text: string): void => { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, text); };

it("is where the installers put Ovis, also where only the folder from before its name is there", () => {
  const home = join(root, "old");
  mkdirSync(join(home, ".config", "herdr-web-ui"), { recursive: true });
  expect(placesOf({ HOME: home }, "darwin")).toMatchObject({ ovis: join(home, ".local/share/ovis"), settings: join(home, ".config/herdr-web-ui"), state: join(home, ".local/state/ovis") });
  mkdirSync(join(home, ".config", "ovis"));
  expect(placesOf({ HOME: home }, "darwin").settings).toBe(join(home, ".config/ovis"));
  expect(placesOf({ USERPROFILE: home, LOCALAPPDATA: join(home, "AppData") }, "win32").ovis).toBe(join(home, "AppData", "ovis"));
});

it("knows a release that is installed, what it runs on and whether the app put it there", () => {
  const places = pc();
  expect(installedIn(places)).toBeNull();
  put(join(places.ovis, "bin", "ovis-server"), "");
  expect(installedIn(places)).toMatchObject({ version: null, onCore: false, byApp: false });
  put(join(places.ovis, "bin", "ovis-server.json"), '{"version":"0.6.0"}');
  put(runtimeMark(places), "herdr-core\n");
  put(appMark(places), "");
  expect(installedIn(places)).toMatchObject({ version: "0.6.0", onCore: true, byApp: true });
  expect([commandEnv(places, false), Object.keys(commandEnv(places, true))]).toEqual([{}, ["HERDR_PLUGIN_CONFIG_DIR", "HERDR_PLUGIN_STATE_DIR"]]);
});

it("finds the state that the settings name, quoted or not, and that of the settings where they name none", () => {
  const places = pc();
  expect(stateOf(places)).toBe(places.settings);
  put(join(places.settings, "env"), "PORT=7317\nOVIS_STATE_DIR='/home/me/.config/Ovis/server'\n");
  expect(stateOf(places)).toBe("/home/me/.config/Ovis/server");
  put(join(places.settings, "env"), "OVIS_STATE_DIR=/srv/ovis\n");
  expect(stateOf(places)).toBe("/srv/ovis");
});

it("tells the home folder of whoever is signed in from one that was borrowed, also by another name of it", () => {
  expect([isOwnHome(pc()), isOwnHome(placesOf({ HOME: userInfo().homedir }, "linux"))]).toEqual([false, true]);
  const other = join(root, "link");
  symlinkSync(userInfo().homedir, other);
  expect(isOwnHome(placesOf({ HOME: other }, "linux"))).toBe(true);
});

it("reads what `ovis status` says first, and nothing out of anything else", () => {
  expect(readStatus("running http://127.0.0.1:7317 (pid 4242)\nmore")).toEqual({ running: true, url: "http://127.0.0.1:7317" });
  expect(readStatus("down http://127.0.0.1:7317")).toEqual({ running: false, url: "http://127.0.0.1:7317" });
  expect([readStatus("usage: ovis"), readStatus("")]).toEqual([null, null]);
});

it("tells an older release from a newer one, a beta being older than its release, and says nothing of what is none", () => {
  for (const [a, b, is] of [["0.5.19", "0.6.0", -1], ["0.6.0", "0.6.0-beta.3", 1], ["0.6.0-beta.10", "0.6.0-beta.9", 1], ["0.10.0", "0.9.9", 1], ["0.6.0", "0.6.0", 0], ["dev", "0.6.0", null], [null, "0.6.0", null]] as const) expect([a, b, compareReleases(a, b)]).toEqual([a, b, is]);
});

it("finds what the app of 0.5 left, once: its state, its port, its session and whether it has devices or an account", () => {
  const app = join(root, "Ovis");
  expect(formerApp(app)).toBeNull();
  put(join(app, "server", "account-pc.json"), '{"v":1,"binding":null}');
  put(join(app, "desktop.json"), '{"port":44771,"server":{"pid":4242,"bun":"/opt/Ovis/resources/ovis/server/ovis-server"}}');
  // an install from before it could choose one had a session of its own, and left the record of a start or its copies of hc
  expect(formerApp(app)).toMatchObject({ state: join(app, "server"), port: 44771, session: "default", devices: 0, account: false });
  put(join(app, "hc-session"), "ovis\n/run/user/1000/herdr-core/ovis.sock");
  expect(formerApp(app)!.session).toBe("ovis");
  put(join(app, "core-session"), "default\n");
  put(join(app, "server", "devices.json"), '{"devices":[{"label":"My phone"},{}]}');
  put(join(app, "server", "account-pc.json"), '{"v":1,"binding":{"account":"a"}}');
  expect(formerApp(app)).toMatchObject({ session: "default", devices: 2, account: true });
  expect(leftoverServer(app)).toEqual({ pid: 4242, program: "/opt/Ovis/resources/ovis/server/ovis-server" });
  put(join(app, "desktop.json"), '{"port":"44771","server":{"pid":1,"bun":"x"}}');
  expect([formerApp(app)!.port, leftoverServer(app)]).toEqual([null, null]);
  markTaken(app, "app");
  expect(formerApp(app)).toBeNull();
});

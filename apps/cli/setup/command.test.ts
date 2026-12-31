import { afterAll, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fn, ROOT } from "../../../scripts/install-sh.test-helpers.ts";
import { commandFile, commandText, pathScript, removeCommand, writeCommand } from "./command.ts";
import { placesOf } from "./places.ts";
import type { Run } from "./service.ts";

const root = mkdtempSync(join(tmpdir(), "ovis-command-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const pc = (platform: NodeJS.Platform = "linux") => { const home = join(root, String(Math.random()).slice(2)); mkdirSync(home); return placesOf({ HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "local") }, platform); };

it("is the command that install.sh writes, as far as that runs a release, so that install.sh knows it as its own", () => {
  const all = Bun.spawnSync(["/bin/sh", "-c", `LAUNCHER_MARK="# ovis launcher, written by install.sh"\nrelease_js() { :; }\n${fn("launcher_text")}\nlauncher_text`]).stdout.toString();
  const text = commandText(pc()), runs = text.slice(0, text.lastIndexOf("fi\n") + 3);
  expect(runs).toContain('exec "$ovis_home/bin/ovis-server" plugin "$@"');
  expect(all.startsWith(runs)).toBe(true);
});

it("is one that install.ps1 takes for its own on Windows", () => {
  const ours = /-notmatch '(\^@echo off[^\n]+\$)'\)/.exec(readFileSync(join(ROOT, "install.ps1"), "utf8"))![1]!;
  expect(commandText(pc("win32"))).toMatch(new RegExp(ours));
});

it("runs the release that is installed, told where its settings and its state are, and says so where there is none", () => {
  const places = pc(), run = () => Bun.spawnSync([commandFile(places), "status", "--json"], { env: { HOME: places.home, PATH: "/usr/bin:/bin" } });
  writeCommand(places);
  expect(statSync(commandFile(places)).mode & 0o111).toBe(0o111);
  const none = run();
  expect([none.exitCode, none.stderr.toString()]).toEqual([1, expect.stringContaining("not installed")]);
  mkdirSync(join(places.ovis, "bin"), { recursive: true });
  writeFileSync(join(places.ovis, "runtime"), "herdr-core\n");
  writeFileSync(join(places.ovis, "bin", "ovis-server"), '#!/bin/sh\necho "$* $HERDR_PLUGIN_CONFIG_DIR $HERDR_PLUGIN_STATE_DIR"\n', { mode: 0o755 });
  expect(run().stdout.toString()).toBe(`plugin status --json ${places.settings} ${places.state}\n`);
});

it("leaves what somebody else has under that name, also a link, and takes only its own away", () => {
  for (const put of [(file: string) => writeFileSync(file, "#!/bin/sh\necho mine\n"), (file: string) => symlinkSync("/bin/true", file)]) {
    const places = pc(), file = commandFile(places);
    mkdirSync(dirname(file), { recursive: true });
    put(file);
    const before = readFileSync(file);
    writeCommand(places);
    removeCommand(places);
    expect(readFileSync(file)).toEqual(before);
  }
  const places = pc();
  writeCommand(places);
  removeCommand(places);
  expect(existsSync(commandFile(places))).toBe(false);
});

it("has the command that a former app wrote for itself lead to this Ovis", () => {
  const places = pc(), app = join(places.home, ".config", "Ovis"), former = join(app, "cli", "ovis");
  writeCommand(places, app);
  expect(existsSync(former)).toBe(false);
  mkdirSync(dirname(former), { recursive: true });
  writeFileSync(former, "#!/bin/sh\nexec /opt/Ovis/resources/ovis/server/ovis-server\n");
  writeCommand(places, app);
  expect(readFileSync(former, "utf8")).toBe(commandText(places));
});

it("puts its folder on the PATH that Windows keeps, and off it again, with a name that has a quote in it", () => {
  const places = pc("win32"), told: string[] = [], runs: Run = (_program, args) => { told.push(args.at(-1)!); return { ok: true, out: "" }; };
  writeCommand(places, undefined, {}, runs);
  removeCommand(places, {}, runs);
  expect(told).toEqual([pathScript(dirname(commandFile(places)), true), pathScript(dirname(commandFile(places)), false)]);
  expect(pathScript("C:\\Users\\O'Neil\\ovis\\cmd", true)).toContain("$dir = 'C:\\Users\\O''Neil\\ovis\\cmd'");
});

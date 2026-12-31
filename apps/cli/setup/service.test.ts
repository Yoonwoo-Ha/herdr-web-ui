import { afterAll, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installerSandbox, ROOT } from "../../../scripts/install-sh.test-helpers.ts";
import { type Places, placesOf } from "./places.ts";
import { agentFile, agentFor, launcherFile, launcherFor, noStartAtSignIn, type Run, RUN_KEY, RUN_NAME, signInCommand, startAtSignIn, startsAtSignIn, UNIT, unitFile, unitFor } from "./service.ts";

const root = mkdtempSync(join(tmpdir(), "ovis-service-")), sandbox = installerSandbox(["say", "fail", "xml_text", "unit_text", "core_service"], "ovis-core-service-");
afterAll(() => { rmSync(root, { recursive: true, force: true }); sandbox.cleanup(); });

const home = (name = "me"): string => { const path = join(root, name, String(Math.random()).slice(2)); mkdirSync(path, { recursive: true }); return path; };
/** What the system is told, and what it answers. */
const system = (answers: (words: string) => boolean | string = () => true) => {
  const told: string[] = [], runs: Run = (program, args) => { const words = [program, ...args].join(" "), said = answers(words); told.push(words); return { ok: said !== false, out: typeof said === "string" ? said : said ? "" : "no" }; };
  return { told, runs };
};

it("writes the very service that install.sh writes, on Linux and on a Mac, also for a folder with signs that such a file reads otherwise", () => {
  for (const [os, tools, file] of [["linux", { systemctl: "exit 0" }, (places: Places) => unitFile(places, {})], ["darwin", { launchctl: "exit 0" }, agentFile]] as const) {
    const pc = sandbox.pc(tools), places = placesOf({ HOME: pc.home }, os);
    // a path may have each of these in it
    const path = `${pc.env["PATH"]}:/opt/50% & "more"\\$HOME <x>`;
    const { code, out } = sandbox.sh(`os=${os}; settings_dir="$HOME/.config/ovis"; state_dir="$HOME/.local/state/ovis"; PATH='${path}' core_service "$HOME/.local/share/ovis/bin/ovis-server" plugin`, pc.env);
    expect([os, code, code === 0 ? "" : out]).toEqual([os, 0, ""]);
    expect(os === "linux" ? unitFor(places, path) : agentFor(places, path)).toBe(readFileSync(file(places), "utf8"));
  }
});

it("writes the very script that install.ps1 starts Ovis by, with its byte order mark and the line ends of Windows", () => {
  const said = /function Write-CoreLauncher \{\s+\$text = @'\r?\n([\s\S]*?)\r?\n'@/.exec(readFileSync(join(ROOT, "install.ps1"), "utf8"))![1]!.replaceAll("\r\n", "\n");
  const places = placesOf({ USERPROFILE: "C:\\Users\\O'Neil 한글", LOCALAPPDATA: "C:\\Users\\O'Neil 한글\\AppData\\Local" }, "win32"), quoted = (text: string): string => text.replaceAll("'", "''");
  expect(launcherFor(places)).toBe(`\uFEFF${said.replace("__CONFIG__", () => quoted(places.settings)).replace("__STATE__", () => quoted(places.state)).replaceAll("\n", "\r\n")}`);
});

it("refuses a line break in what such a file says, which would begin a line of its own there", () => {
  const places = placesOf({ HOME: "/home/me" }, "linux");
  for (const write of [unitFor, agentFor]) expect(() => write(places, "/bin\nExecStart=/bin/false")).toThrow("line break");
});

it("starts Ovis at sign-in by the system's own service, and says why where the system has none or does not take it", () => {
  const places = placesOf({ HOME: home() }, "linux"), { told, runs } = system();
  expect(startAtSignIn(places, "/bin", {}, runs)).toBeNull();
  expect(readFileSync(unitFile(places, {}), "utf8")).toBe(unitFor(places, "/bin"));
  expect(told).toEqual(["systemctl --user show-environment", "systemctl --user daemon-reload", `systemctl --user enable ${UNIT}`, `systemctl --user restart ${UNIT}`]);
  expect(startsAtSignIn(places, {}, runs)).toBe("yes");

  const bare = placesOf({ HOME: home() }, "linux");
  expect(startAtSignIn(bare, "/bin", {}, () => ({ ok: false, out: "" }))).toContain("systemd");
  expect(startAtSignIn(bare, "/bin", {}, system((words) => !words.includes("show-environment")).runs)).toBe("no");
  expect(existsSync(unitFile(bare, {}))).toBe(false);
  expect(startAtSignIn(placesOf({ HOME: home() }, "darwin"), "/bin", {}, system((words) => !words.includes("bootstrap")).runs)).toBe("no");
});

it("leaves a value of somebody else under the name of its start on Windows, and takes its own away", () => {
  const places = placesOf({ USERPROFILE: home(), LOCALAPPDATA: home() }, "win32"), env = { SystemRoot: "C:\\Windows" };
  const other = system((words) => words.startsWith("reg.exe query") ? `    ${RUN_NAME}    REG_SZ    C:\\tools\\other.exe` : true);
  expect(startAtSignIn(places, "", env, other.runs)).toContain(RUN_NAME);
  noStartAtSignIn(places, env, other.runs);
  expect(other.told.every((words) => words.startsWith("reg.exe query"))).toBe(true);

  // that of an Ovis from install.ps1 is the app's own as well
  const own = system((words) => words.startsWith("reg.exe query") ? `    ${RUN_NAME}    REG_SZ    ${signInCommand({ ...places, ovis: "C:\\Users\\me\\AppData\\Local\\ovis" }, env).replaceAll("/", "\\")}` : true);
  mkdirSync(places.ovis, { recursive: true });
  expect(startAtSignIn(places, "", env, own.runs)).toBeNull();
  expect(own.told.at(-1)).toContain(`reg.exe add ${RUN_KEY} /v ${RUN_NAME} /t REG_SZ`);
  noStartAtSignIn(places, env, own.runs);
  expect(own.told.at(-1)).toBe(`reg.exe delete ${RUN_KEY} /v ${RUN_NAME} /f`);
  expect(existsSync(launcherFile(places))).toBe(false);
});

it("ends its start at sign-in, and does nothing where there is none", () => {
  const places = placesOf({ HOME: home() }, "linux"), none = system();
  noStartAtSignIn(places, {}, none.runs);
  expect(none.told).toEqual([]);
  mkdirSync(join(unitFile(places, {}), ".."), { recursive: true });
  writeFileSync(unitFile(places, {}), unitFor(places, "/bin"));
  const { told, runs } = system();
  noStartAtSignIn(places, {}, runs);
  expect([existsSync(unitFile(places, {})), told]).toEqual([false, [`systemctl --user disable ${UNIT}`, "systemctl --user daemon-reload"]]);
});

import { expect, it } from "bun:test";
import { join, resolve } from "node:path";
import { piFollowUpKey } from "./pi-keys.ts";

const none = () => undefined;
const linuxFacts = (over: Parameters<typeof piFollowUpKey>[1] = {}) => ({
  platform: "linux",
  env: {},
  home: "/home/me",
  procVersion: () => "Linux version 6.1 gcc",
  keybindings: none,
  ...over,
});

it("uses Alt+Enter on plain Linux and macOS", () => {
  expect(piFollowUpKey(false, linuxFacts())).toBe("alt+enter");
  expect(piFollowUpKey(false, { platform: "darwin", env: {}, home: "/home/me", keybindings: none })).toBe("alt+enter");
});

it("uses Ctrl+Q on Windows and WSL, as Pi does", () => {
  expect(piFollowUpKey(false, { platform: "win32", env: {}, home: "/home/me", keybindings: none })).toBe("ctrl+q");
  expect(piFollowUpKey(true, linuxFacts())).toBe("ctrl+q");
  expect(piFollowUpKey(false, linuxFacts({ env: { WSL_DISTRO_NAME: "Ubuntu" } }))).toBe("ctrl+q");
  expect(piFollowUpKey(false, linuxFacts({ procVersion: () => "Linux version 6.6-microsoft-standard-WSL2" }))).toBe("ctrl+q");
});

it("follows keybindings.json overrides, strips UTF-8 BOM, supports legacy followUp, and trims arrays", () => {
  const dirs: string[] = [];
  const facts = (json: string, extra: Parameters<typeof piFollowUpKey>[1] = {}) => linuxFacts({
    env: { PI_CODING_AGENT_DIR: "/agent" },
    keybindings: (dir: string) => (dirs.push(dir), json),
    ...extra,
  });
  expect(piFollowUpKey(false, facts('{"app.message.followUp":["ctrl+j","alt+enter"]}'))).toBe("ctrl+j");
  expect(piFollowUpKey(false, facts('{"app.message.followUp":"ctrl+k"}'))).toBe("ctrl+k");
  expect(piFollowUpKey(false, facts('\uFEFF{"app.message.followUp":"ctrl+j"}'))).toBe("ctrl+j");
  expect(piFollowUpKey(false, facts('{"followUp":"ctrl+m"}'))).toBe("ctrl+m");
  expect(piFollowUpKey(false, facts('{"app.message.followUp":"ctrl+j","followUp":"ctrl+m"}'))).toBe("ctrl+j");
  expect(piFollowUpKey(false, facts('{"app.message.followUp":["", "  ", " ctrl+j "]}'))).toBe("ctrl+j");
  expect(piFollowUpKey(false, facts('{"app.message.followUp":"tab"}'))).toBe("tab");
  expect(piFollowUpKey(false, facts('{"app.message.followUp":"shift+tab"}'))).toBe("shift+tab");
  expect(piFollowUpKey(false, facts('{"app.message.followUp":"ctrl+shift+enter"}'))).toBe("ctrl+shift+enter");
  expect(piFollowUpKey(false, facts("not json"))).toBe("alt+enter");
  expect(dirs[0]).toBe(resolve("/agent"));
});

it("falls back to the platform default on unsupported or invalid keybindings", () => {
  for (const invalid of ["super+k", "return", "alt+return", "pageUp", "ctrl+pageUp", "ctrl+ctrl+q", "a", "bogus", "", "ctrl+"]) {
    const json = JSON.stringify({ "app.message.followUp": invalid });
    expect(piFollowUpKey(false, linuxFacts({ keybindings: () => json }))).toBe("alt+enter");
    expect(piFollowUpKey(false, linuxFacts({ env: { WSL_DISTRO_NAME: "Ubuntu" }, keybindings: () => json }))).toBe("ctrl+q");
  }
  // An array with an unsupported key followed by a valid one picks the valid key.
  expect(piFollowUpKey(false, linuxFacts({ keybindings: () => '{"app.message.followUp":["super+k","ctrl+j"]}' }))).toBe("ctrl+j");
  // Empty array falls back rather than reviving legacy followUp.
  expect(piFollowUpKey(false, linuxFacts({ keybindings: () => '{"app.message.followUp":[],"followUp":"ctrl+m"}' }))).toBe("alt+enter");
});

it("normalizes PI_CODING_AGENT_DIR (~, ~/..., file://) and honors per-pane agentDir", () => {
  const seen: string[] = [];
  const read = (dir: string) => (seen.push(dir), '{"app.message.followUp":"ctrl+j"}');
  expect(piFollowUpKey(false, linuxFacts({ env: { PI_CODING_AGENT_DIR: "~" }, home: "/home/me", keybindings: read }))).toBe("ctrl+j");
  expect(piFollowUpKey(false, linuxFacts({ env: { PI_CODING_AGENT_DIR: "~/alt" }, home: "/home/me", keybindings: read }))).toBe("ctrl+j");
  if (process.platform !== "win32") {
    expect(piFollowUpKey(false, linuxFacts({ env: { PI_CODING_AGENT_DIR: "file:///tmp/pi%20profile" }, home: "/home/me", keybindings: read }))).toBe("ctrl+j");
  }
  expect(piFollowUpKey(false, linuxFacts({ env: { PI_CODING_AGENT_DIR: "/host/agent" }, agentDir: "/pane/agent", keybindings: read }))).toBe("ctrl+j");
  const expected = process.platform === "win32"
    ? ["/home/me", join("/home/me", "alt"), "/pane/agent"]
    : ["/home/me", join("/home/me", "alt"), "/tmp/pi profile", "/pane/agent"];
  expect(seen).toEqual(expected);
});

it("does not read local keybindings.json for a remote Windows pane bridged from Linux/macOS", () => {
  let reads = 0;
  const read = () => { reads++; return '{"app.message.followUp":"ctrl+j"}'; };
  expect(piFollowUpKey(true, linuxFacts({ keybindings: read }))).toBe("ctrl+q");
  expect(piFollowUpKey(true, { platform: "darwin", env: {}, home: "/home/me", keybindings: read })).toBe("ctrl+q");
  expect(reads).toBe(0);
  // A local Windows host still reads its own keybindings.json.
  expect(piFollowUpKey(true, { platform: "win32", env: {}, home: "/home/me", keybindings: read })).toBe("ctrl+j");
  expect(reads).toBe(1);
});

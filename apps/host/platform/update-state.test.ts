import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { defaultStateDir, releaseIn, updateStateDir } from "./update-state.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const configHome = (): string => {
  const root = mkdtempSync(join(tmpdir(), "ovis-state-dir-"));
  roots.push(root);
  return root;
};

describe("defaultStateDir", () => {
  it("uses XDG_CONFIG_HOME/ovis by default and honors OVIS_STATE_DIR", () => {
    const config = configHome();
    expect(defaultStateDir({ XDG_CONFIG_HOME: config })).toBe(join(config, "ovis"));
    expect(defaultStateDir({ XDG_CONFIG_HOME: config, OVIS_STATE_DIR: "/srv/ovis" })).toBe("/srv/ovis");
  });

  it("keeps an install whose state never moved on the dir from before the rename, but not for a bridge registry alone", () => {
    const config = configHome();
    const legacy = join(config, "herdr-web-ui");
    mkdirSync(join(legacy, "bridges"), { recursive: true });
    expect(defaultStateDir({ XDG_CONFIG_HOME: config })).toBe(join(config, "ovis"));
    mkdirSync(join(legacy, "relay"));
    writeFileSync(join(legacy, "relay", "state.json"), "{}");
    expect(defaultStateDir({ XDG_CONFIG_HOME: config })).toBe(legacy);
  });

  it("takes a merge's copies for no state of the old dir's own once both dirs hold its record, whatever they say", () => {
    const config = configHome();
    const legacy = join(config, "herdr-web-ui"), next = join(config, "ovis");
    for (const [dir, devices] of [[legacy, "copied"], [next, "in use"]] as const) { mkdirSync(dir); writeFileSync(join(dir, "devices.json"), devices); }
    expect(defaultStateDir({ XDG_CONFIG_HOME: config })).toBe(legacy);
    writeFileSync(join(legacy, "state-merge.json"), "{}");
    expect(defaultStateDir({ XDG_CONFIG_HOME: config })).toBe(legacy);
    writeFileSync(join(next, "state-merge.json"), "{}");
    expect(defaultStateDir({ XDG_CONFIG_HOME: config })).toBe(next);
    for (const name of ["tailnet-nodes.json", "account-pending.json", "devices.json.12.abcdef.tmp"]) writeFileSync(join(legacy, name), "{}");
    expect(defaultStateDir({ XDG_CONFIG_HOME: config })).toBe(next);
    writeFileSync(join(legacy, "account-move.json.lock"), "");
    expect(defaultStateDir({ XDG_CONFIG_HOME: config })).toBe(next);
    mkdirSync(join(legacy, "relay"));
    expect(defaultStateDir({ XDG_CONFIG_HOME: config })).toBe(legacy);
  });

  it("keeps an installed supervisor on its checkout and port's state dir", () => {
    const config = configHome();
    const root = join(config, "checkout");
    const custom = join(config, "custom-state");
    const port = 7317;
    const directory = join(updateStateDir(root, port, custom), "release-next");
    mkdirSync(directory, { recursive: true });
    const supervisor = { root, port, directory };
    expect(defaultStateDir({ XDG_CONFIG_HOME: config }, supervisor)).toBe(custom);
    expect(defaultStateDir({ XDG_CONFIG_HOME: config }, { ...supervisor, port: port + 1 })).toBe(join(config, "ovis"));
    expect(defaultStateDir({ XDG_CONFIG_HOME: config }, { ...supervisor, root: join(config, "other") })).toBe(join(config, "ovis"));
    expect(defaultStateDir({ XDG_CONFIG_HOME: config, OVIS_STATE_DIR: "/srv/ovis" }, supervisor)).toBe("/srv/ovis");
  });
});

// 0.4.x-0.5.16 moved ~/.config/herdr-web-ui to ~/.config/ovis and left a link in its place, and a launcher from before
// the rename still hands that link on as OVIS_STATE_DIR (#5776)
describe.skipIf(process.platform === "win32")("the link the state dir's move left under its old name", () => {
  const moved = () => {
    const config = realpathSync(configHome());
    const next = join(config, "ovis");
    const legacy = join(config, "herdr-web-ui");
    mkdirSync(next, { mode: 0o700 });
    return { config, next, legacy };
  };

  it("names the state dir it points to when an old launcher sets it as OVIS_STATE_DIR", () => {
    const { config, next, legacy } = moved();
    symlinkSync(next, legacy);
    expect(defaultStateDir({ XDG_CONFIG_HOME: config, OVIS_STATE_DIR: legacy })).toBe(next);
  });

  it("is the only link that does: any other is kept as named, for the state folder's check to refuse", () => {
    const planted: [string, (paths: ReturnType<typeof moved>) => string][] = [
      ["a link to another folder", ({ config, legacy }) => { mkdirSync(join(config, "elsewhere"), { mode: 0o700 }); symlinkSync(join(config, "elsewhere"), legacy); return legacy; }],
      ["a link that reaches the state dir by another spelling", ({ legacy }) => { symlinkSync("ovis", legacy); return legacy; }],
      ["a link to a state dir others may write to", ({ next, legacy }) => { chmodSync(next, 0o770); symlinkSync(next, legacy); return legacy; }],
      ["a link to a state dir that is a link itself", ({ config, next, legacy }) => {
        rmSync(next, { recursive: true });
        mkdirSync(join(config, "real"), { mode: 0o700 });
        symlinkSync(join(config, "real"), next);
        symlinkSync(next, legacy);
        return legacy;
      }],
      ["the same link under another name", ({ config, next }) => { symlinkSync(next, join(config, "other")); return join(config, "other"); }],
    ];
    for (const [name, plant] of planted) {
      const paths = moved();
      const given = plant(paths);
      expect({ name, dir: defaultStateDir({ XDG_CONFIG_HOME: paths.config, OVIS_STATE_DIR: given }) }).toEqual({ name, dir: given });
    }
  });
});

describe("a state dir reached through a symlink", () => {
  // $HOME as /home/<user> -> /data00/home/<user>: the launcher names the state dir through the
  // link, and Bun runs the installed release's supervisor from the real path (#2029)
  it("is named by an installed release's supervisor as the launcher names it", () => {
    const base = realpathSync(configHome());
    const volume = join(base, "volume", "home");
    mkdirSync(volume, { recursive: true });
    const home = join(base, "home");
    symlinkSync(volume, home);
    const config = join(home, ".config");
    const next = join(config, "ovis");
    const root = join(base, "checkout");
    const port = 7317;
    const release = join(updateStateDir(root, port, next), "release-next");
    mkdirSync(release, { recursive: true });
    // what the release's supervisor gets from import.meta.dir
    const directory = realpathSync(release);
    expect(directory).not.toBe(release);
    expect(defaultStateDir({ XDG_CONFIG_HOME: config }, { root, port, directory })).toBe(next);
  });

  it("holds a release recorded under either of its names, named as the state dir is", () => {
    const base = realpathSync(configHome());
    const state = join(base, "volume", "state");
    mkdirSync(join(state, "release-a"), { recursive: true });
    const linked = join(base, "state");
    symlinkSync(state, linked);
    expect(releaseIn(linked, join(state, "release-a"))).toBe(join(linked, "release-a"));
    expect(releaseIn(state, join(linked, "release-a"))).toBe(join(state, "release-a"));
    expect(releaseIn(state, join(state, "release-a"))).toBe(join(state, "release-a"));
  });

  it("holds no directory outside it, however the recorded name reaches it", () => {
    const base = realpathSync(configHome());
    const state = join(base, "state");
    const outside = join(base, "outside");
    for (const dir of [join(state, "release-good"), join(outside, "release-good"), join(outside, "child"), join(`${state}-other`, "release-x")]) mkdirSync(dir, { recursive: true });
    // a release-* name that links outside
    symlinkSync(join(outside, "release-good"), join(state, "release-link"));
    expect(releaseIn(state, join(state, "release-link"))).toBeNull();
    // a link and then `..`: a process started there runs in outside/release-good, not state/release-good
    symlinkSync(join(outside, "child"), join(state, "alias"));
    expect(releaseIn(state, [state, "alias", "..", "release-good"].join(sep))).toBeNull();
    expect(releaseIn(state, [state, ".", "release-good"].join(sep))).toBeNull();
    expect(releaseIn(state, relative(process.cwd(), join(state, "release-good")))).toBeNull();
    expect(releaseIn(state, join(`${state}-other`, "release-x"))).toBeNull();
    expect(releaseIn(state, join(state, "release-missing"))).toBeNull();
    expect(releaseIn(state, join(state, "release-good"))).toBe(join(state, "release-good"));
  });
});

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ghosttyConfigFiles, readGhosttyConfig, type GhosttyPlaces } from "./ghostty-config.ts";

let home: string;
let places: GhosttyPlaces;
const put = (path: string, text: string): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ovis-ghostty-config-"));
  places = { env: {}, platform: "linux", home };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("readGhosttyConfig", () => {
  it("loads a file's config-file includes after the whole file, relative to it, so a line after the include does not win", () => {
    const config = put(join(home, ".config", "ghostty", "config"), "font-size = 12\nconfig-file = parts/fonts\nfont-size = 14\nbackground = #111111\n");
    put(join(home, ".config", "ghostty", "parts", "fonts"), "font-size = 16\nfont-family = Iosevka\nconfig-file = ../colors\n");
    put(join(home, ".config", "ghostty", "colors"), "background = #222222\npalette = 1=#cc6666\n");
    const read = readGhosttyConfig(null, places);
    if (!("files" in read)) throw new Error(JSON.stringify(read));
    expect(read.files).toEqual([config, join(home, ".config", "ghostty", "parts", "fonts"), join(home, ".config", "ghostty", "colors")]);
    expect(read.fontSize).toBe("16");
    expect(read.fontFamily).toEqual(["Iosevka"]);
    expect(read.colors).toEqual({ background: "#222222", palette: { "1": "#cc6666" } });
    expect(read.unread).toEqual([]);
  });

  it("passes over a missing ? include, reports a missing required one, and reads a file met again once", () => {
    const config = put(join(home, ".config", "ghostty", "config.ghostty"), "config-file = ?machine-local\nconfig-file = nowhere\nconfig-file = loop\n");
    put(join(home, ".config", "ghostty", "loop"), "font-size = 11\nconfig-file = config.ghostty\n");
    const read = readGhosttyConfig(null, places);
    if (!("files" in read)) throw new Error(JSON.stringify(read));
    expect(read.fontSize).toBe("11");
    expect(read.unread).toEqual([
      { kind: "config-file", path: join(home, ".config", "ghostty", "nowhere"), reason: "unreadable" },
      { kind: "config-file", path: config, reason: "repeated" },
    ]);
  });

  it("reads every file where Ghostty looks, config before config.ghostty, XDG_CONFIG_HOME first", () => {
    const xdg = join(home, "xdg");
    expect(ghosttyConfigFiles({ ...places, env: { XDG_CONFIG_HOME: xdg } })).toEqual([join(xdg, "ghostty", "config"), join(xdg, "ghostty", "config.ghostty")]);
    expect(ghosttyConfigFiles({ ...places, platform: "darwin" }).slice(2)).toEqual([
      join(home, "Library", "Application Support", "com.mitchellh.ghostty", "config"),
      join(home, "Library", "Application Support", "com.mitchellh.ghostty", "config.ghostty"),
    ]);
    put(join(home, ".config", "ghostty", "config.ghostty"), "font-size = 12\nfont-family = A\n");
    put(join(home, ".config", "ghostty", "config"), "font-size = 13\n");
    const read = readGhosttyConfig(null, places);
    if (!("files" in read)) throw new Error(JSON.stringify(read));
    expect([read.fontSize, read.fontFamily]).toEqual(["12", ["A"]]);
  });

  it("looks a theme name up in the user's themes folder, then an installed one, and reads only its colors", () => {
    put(join(home, ".config", "ghostty", "config"), "theme = Mine\nbackground = #010101\n");
    put(join(home, ".config", "ghostty", "themes", "Mine"), "background = #282a36\nforeground = #f8f8f2\npalette = 4=#bd93f9\ntheme = Elsewhere\nfont-size = 30\n");
    const read = readGhosttyConfig(null, places);
    if (!("files" in read)) throw new Error(JSON.stringify(read));
    expect(read.themes).toEqual([{ name: "Mine", colors: { background: "#282a36", foreground: "#f8f8f2", palette: { "4": "#bd93f9" } } }]);
    expect(read.colors.background).toBe("#010101");
    expect(read.fontSize).toBeUndefined();
    const resources = join(home, "resources");
    put(join(resources, "themes", "Shipped"), "background = #000000\n");
    put(join(home, ".config", "ghostty", "config"), "theme = light:Shipped,dark:Mine\n");
    const pair = readGhosttyConfig(null, { ...places, env: { GHOSTTY_RESOURCES_DIR: resources } });
    if (!("files" in pair)) throw new Error(JSON.stringify(pair));
    expect(pair.themes.map(({ name, side }) => [name, side])).toEqual([["Mine", "dark"], ["Shipped", "light"]]);
  });

  it("reports a theme it cannot find, and one named with a path that is not absolute", () => {
    put(join(home, ".config", "ghostty", "config"), "theme = No Such Theme\n");
    expect(readGhosttyConfig(null, places)).toMatchObject({ themes: [], unread: [{ kind: "theme", path: "No Such Theme", reason: "unreadable" }] });
    put(join(home, ".config", "ghostty", "themes", "sub", "x"), "background = #000000\n");
    put(join(home, ".config", "ghostty", "config"), "theme = sub/x\n");
    expect(readGhosttyConfig(null, places)).toMatchObject({ themes: [], unread: [{ kind: "theme", path: "sub/x", reason: "unreadable" }] });
  });

  it("reads a chosen file at an absolute or ~/ path, an include relative to the path as given (as Ghostty, a link not followed), and refuses a relative one", () => {
    const chosen = put(join(home, "dotfiles", "ghostty"), "font-size = 15\nconfig-file = extra\n");
    put(join(home, "dotfiles", "extra"), "font-family = Fira Code\n");
    put(join(home, "links", "extra"), "font-family = Beside The Link\n");
    symlinkSync(chosen, join(home, "links", "ghostty"));
    expect(readGhosttyConfig("~/dotfiles/ghostty", places)).toMatchObject({ fontSize: "15", fontFamily: ["Fira Code"] });
    expect(readGhosttyConfig(join(home, "links", "ghostty"), places)).toMatchObject({ fontSize: "15", fontFamily: ["Beside The Link"] });
    expect(readGhosttyConfig("dotfiles/ghostty", places)).toEqual({ refused: "the path has to be absolute or start with ~/" });
  });

  it("loads the default config before config.ghostty, so config.ghostty wins, as Ghostty's loadDefaultFiles does", () => {
    put(join(home, ".config", "ghostty", "config"), "font-size = 10\n");
    put(join(home, ".config", "ghostty", "config.ghostty"), "font-size = 20\n");
    expect(readGhosttyConfig(null, places)).toMatchObject({ fontSize: "20" });
  });

  it("loads includes as one queue after the files that listed them: A and B, then the C that A listed", () => {
    const main = put(join(home, "main"), "config-file = A\nconfig-file = B\n");
    put(join(home, "A"), "config-file = C\n");
    put(join(home, "B"), "font-size = 11\n");
    put(join(home, "C"), "font-size = 12\n");
    expect(readGhosttyConfig(main, places)).toMatchObject({ files: [main, join(home, "A"), join(home, "B"), join(home, "C")], fontSize: "12" });
  });

  it("clears the whole include queue on an empty config-file, and takes a quoted ? as optional, as Ghostty does", () => {
    const main = put(join(home, "main"), "config-file = A\nconfig-file = B\nconfig-file = \"?nowhere\"\n");
    put(join(home, "A"), "font-size = 9\nconfig-file =\n");
    put(join(home, "B"), "font-size = 11\n");
    expect(readGhosttyConfig(main, places)).toMatchObject({ files: [main, join(home, "A")], fontSize: "9", unread: [] });
  });

  it("keeps both sides of a light and dark pair that name one theme file", () => {
    put(join(home, ".config", "ghostty", "themes", "Mine"), "background = #101010\nforeground = #eeeeee\n");
    const config = put(join(home, "pair"), "theme = dark:Mine,light:Mine\n");
    const read = readGhosttyConfig(config, places);
    if (!("files" in read)) throw new Error(JSON.stringify(read));
    expect(read.themes.map(({ name, side, colors }) => [name, side, colors.background])).toEqual([["Mine", "dark", "#101010"], ["Mine", "light", "#101010"]]);
    expect(read.unread).toEqual([]);
  });

  it("expands ~/ in a theme path", () => {
    put(join(home, "mytheme"), "background = #123456\n");
    const config = put(join(home, "t"), "theme = ~/mytheme\n");
    expect(readGhosttyConfig(config, places)).toMatchObject({ themes: [{ name: "~/mytheme", colors: { background: "#123456" } }], unread: [] });
  });

  it("names only keys shaped as Ghostty's, at most 50, counting the rest and every other line, never sending their text", () => {
    const keys = Array.from({ length: 60 }, (_, at) => `made-up-key-${at}`);
    const config = put(join(home, "many"), `-----BEGIN OPENSSH PRIVATE KEY-----\nOPENAI_API_KEY=sk-live\n{"token":"x"}\n${keys.map((key) => `${key} = 1`).join("\n")}\n`);
    const read = readGhosttyConfig(config, places);
    if (!("files" in read)) throw new Error(JSON.stringify(read));
    expect(read.others).toEqual(keys.slice(0, 50));
    expect([read.moreOthers, read.unparsed]).toEqual([10, 3]);
    expect(JSON.stringify(read)).not.toMatch(/BEGIN|OPENAI|sk-live|token/);
  });

  it("reads no file the file policy refuses, nor a FIFO, and says nothing more of a typed path than that it is no readable config", () => {
    const state = join(home, "state");
    const config = put(join(state, "ghostty"), "font-size = 13\n");
    const fifo = join(home, "fifo");
    execFileSync("mkfifo", [fifo]);
    const env = put(join(home, ".env"), "font-size = 13\n");
    for (const path of [config, fifo, env, join(home, "none"), home]) expect(readGhosttyConfig(path, places, { stateDir: state })).toEqual({ unreadable: [] });
  });

  it("names the files it looked for when there is no config, and nothing of a typed path", () => {
    expect(readGhosttyConfig(null, places)).toEqual({ unreadable: ghosttyConfigFiles(places) });
    expect(readGhosttyConfig(join(home, "none"), places)).toEqual({ unreadable: [] });
  });
});

import { describe, expect, it } from "bun:test";
import { emptyGhostty, type GhosttyConfigRead } from "../../../../packages/protocol/ghostty-config.ts";
import { GHOSTTY_THEME_NAME, ghosttyImport } from "./ghosttyConfig.ts";

const read = (over: Partial<GhosttyConfigRead> = {}): GhosttyConfigRead => ({ ...emptyGhostty(), files: ["/home/me/.config/ghostty/config"], unread: [], themes: [], moreOthers: 0, ...over });

describe("ghosttyImport", () => {
  it("takes the terminal font list, its size rounded into Ovis's range, and the nearest scrollback choice", () => {
    const result = ghosttyImport(read({ fontFamily: ["JetBrains Mono", "Noto Sans CJK KR"], fontSize: "13.5", scrollbackLimit: "10_000_000" }), true);
    expect(result.patch).toEqual({ terminalFontFamily: "\"JetBrains Mono\", \"Noto Sans CJK KR\"", terminalFontSize: 14, terminalScrollbackMb: 10 });
    expect(ghosttyImport(read({ fontSize: "40", scrollbackLimit: "unlimited" }), true).patch).toEqual({ terminalFontSize: 22, terminalScrollbackMb: 50 });
    expect(ghosttyImport(read({ scrollbackLimit: "0x100000" }), true).patch).toEqual({ terminalScrollbackMb: 2 });
  });

  it("skips what Ovis cannot take, saying why, and applies nothing for it", () => {
    const result = ghosttyImport(read({ fontSize: "big", scrollbackLimit: "1000", colors: { background: "black", palette: {} }, others: ["cursor-style", "copy-on-select", "cursor-color", "font-family-bold", "keybind", "window-padding-x"] }), false);
    expect(result.patch).toEqual({});
    expect(result.theme).toBeNull();
    expect(result.skipped).toEqual([
      { key: "font-size", reason: "not-number", detail: "big" },
      { key: "scrollback-limit-bytes", reason: "history-herdr" },
      { key: "background", reason: "not-color", detail: "black" },
      { key: "cursor-style", reason: "cursor" },
      { key: "copy-on-select", reason: "copy-on-select" },
      { key: "cursor-color", reason: "theme-drawn" },
      { key: "font-family-bold", reason: "font-style" },
    ]);
    expect(result.unused).toEqual(["keybind", "window-padding-x"]);
    expect([result.moreUnused, result.unparsed]).toEqual([0, 0]);
    expect(ghosttyImport(read({ others: ["keybind"], moreOthers: 7, unparsed: 3 }), true)).toMatchObject({ unused: ["keybind"], moreUnused: 7, unparsed: 3 });
  });

  it("makes the colors one imported theme: background and foreground as base00 and base05, palette 1-6 and 8 as its hues", () => {
    const result = ghosttyImport(read({ colors: { background: "#1d1f21", foreground: "c5c8c6", selectionBackground: "#373b41", palette: { "0": "#000000", "1": "#cc6666", "2": "#b5bd68", "3": "#f0c674", "4": "#81a2be", "5": "#b294bb", "6": "#8abeb7", "8": "#666666", "12": "#0000ff" } } }), true);
    expect(result.theme?.name).toBe(GHOSTTY_THEME_NAME);
    expect(result.theme?.light).toBeUndefined();
    expect(result.theme?.dark).toMatchObject({ base00: "#1d1f21", base05: "#c5c8c6", base02: "#373b41", base08: "#cc6666", base0B: "#b5bd68", base0A: "#f0c674", base0D: "#81a2be", base0E: "#b294bb", base0C: "#8abeb7", base03: "#666666" });
    expect(result.applied.filter(({ setting }) => setting === "colors").map(({ key, value }) => [key, value])).toEqual([
      ["background", "#1d1f21"], ["foreground", "#c5c8c6"], ["selection-background", "#373b41"], ["palette", "1–6, 8"],
    ]);
    expect(result.skipped).toEqual([{ key: "palette", reason: "palette-ansi", detail: "0, 12" }]);
  });

  it("draws the theme's colors under the config's own, and a light and dark pair as the two sides", () => {
    const dark = { background: "#282a36", foreground: "#f8f8f2", palette: { "1": "#ff5555" } };
    const light = { background: "#faf4ed", foreground: "#575279", palette: { "1": "#b4637a" } };
    const single = ghosttyImport(read({ theme: "Dracula", themes: [{ name: "Dracula", colors: dark }], colors: { foreground: "#eeeeee", palette: {} } }), true);
    expect(single.theme?.dark).toMatchObject({ base00: "#282a36", base05: "#eeeeee", base08: "#ff5555" });
    expect(single.applied.map(({ key }) => key)).toEqual(["foreground", "palette", "theme"]);
    const pair = ghosttyImport(read({ theme: "light:Dawn,dark:Dracula", themes: [{ name: "Dracula", side: "dark", colors: dark }, { name: "Dawn", side: "light", colors: light }] }), true);
    expect(pair.theme?.dark).toMatchObject({ base00: "#282a36", base08: "#ff5555" });
    expect(pair.theme?.light).toMatchObject({ base00: "#faf4ed", base05: "#575279", base08: "#b4637a" });
  });

  it("fills Ghostty's own background and foreground where only the palette is set", () => {
    expect(ghosttyImport(read({ colors: { palette: { "4": "#0000ff" } } }), true).theme?.dark).toMatchObject({ base00: "#282c34", base05: "#ffffff", base0D: "#0000ff" });
  });

  it("makes no theme of palette colors that have no place, nor of a theme's colors Ovis cannot read, and reports only what it took", () => {
    const onlySkipped = ghosttyImport(read({ colors: { palette: { "0": "#000000", "12": "#0000ff" } } }), true);
    expect(onlySkipped.theme).toBeNull();
    expect(onlySkipped.applied).toEqual([]);
    const bad = ghosttyImport(read({ theme: "Odd", themes: [{ name: "Odd", colors: { background: "black", foreground: "#eeeeee", palette: { "1": "bad", "2": "#00ff00" } } }] }), true);
    expect(bad.applied.map(({ key, value }) => [key, value])).toEqual([["palette", "2"], ["theme", "Odd"]]);
    expect(bad.skipped).toEqual([{ key: "background", reason: "not-color", detail: "black" }, { key: "palette", reason: "not-color", detail: "1=bad" }]);
    expect(bad.theme?.dark).toMatchObject({ base00: "#282c34", base05: "#eeeeee", base0B: "#00ff00" });
  });

  it("takes a key named like an Object property for an unused key", () => {
    expect(ghosttyImport(read({ others: ["constructor", "cursor-style"] }), true)).toMatchObject({ unused: ["constructor"], skipped: [{ key: "cursor-style", reason: "cursor" }] });
  });

  it("lists includes and themes that were not read as skipped", () => {
    const result = ghosttyImport(read({ theme: "/abs/theme", unread: [{ kind: "config-file", path: "/home/me/nowhere", reason: "unreadable" }, { kind: "theme", path: "/abs/theme", reason: "unreadable" }] }), true);
    expect(result.skipped).toEqual([
      { key: "config-file", reason: "unreadable", detail: "/home/me/nowhere" },
      { key: "theme", reason: "unreadable", detail: "/abs/theme" },
    ]);
    expect(result.theme).toBeNull();
  });
});

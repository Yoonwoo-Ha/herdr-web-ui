import { describe, expect, it } from "bun:test";
import { emptyGhostty, foldGhostty, ghosttyInteger, ghosttyThemeNames, parseGhosttyConfig, type GhosttyInclude } from "./ghostty-config.ts";

const fold = (text: string, themeFile = false, queue: GhosttyInclude[] = []) => {
  const values = emptyGhostty();
  foldGhostty(values, parseGhosttyConfig(text), themeFile ? null : { queue, resolve: (path) => `/base/${path}` });
  return { values, includes: queue };
};

describe("parseGhosttyConfig", () => {
  it("reads key = value lines as Ghostty does: comments only on their own line, whitespace and CRLF trimmed, one pair of quotes taken off", () => {
    const text = "\ufeff# my config\r\n\r\n  font-family = \"JetBrains Mono\"  \r\nbackground=#282c34\n\t# indented comment\nfont-size   =   13.5\nkeybind = ctrl+z=close_surface\ntitle = \"a \\\"quoted\\\" word\"\nwindow-decoration\n";
    expect(parseGhosttyConfig(text)).toEqual([
      { key: "font-family", value: "JetBrains Mono" },
      { key: "background", value: "#282c34" },
      { key: "font-size", value: "13.5" },
      { key: "keybind", value: "ctrl+z=close_surface" },
      { key: "title", value: "a \\\"quoted\\\" word" },
      { key: "window-decoration", value: null },
    ]);
  });

  it("keeps a # after the start of a line as part of the value, and skips a line past Ghostty's 4096 limit", () => {
    expect(parseGhosttyConfig(`foreground = #ffffff # not a comment\nfont-family = ${"x".repeat(5000)}\n`)).toEqual([
      { key: "foreground", value: "#ffffff # not a comment" },
    ]);
  });
});

describe("foldGhostty", () => {
  it("lets a later line win, and an empty value go back to the default", () => {
    const { values } = fold("font-size = 12\nfont-size = 15\nbackground = 101010\nbackground =\ntheme = Dracula\n");
    expect(values.fontSize).toBe("15");
    expect(values.colors.background).toBeUndefined();
    expect(values.theme).toBe("Dracula");
  });

  it("adds up repeated font-family lines into a fallback list that an empty one clears", () => {
    expect(fold("font-family = Iosevka\nfont-family = Noto Sans CJK KR\n").values.fontFamily).toEqual(["Iosevka", "Noto Sans CJK KR"]);
    expect(fold("font-family = Iosevka\nfont-family =\nfont-family = \"Fira Code\"\n").values.fontFamily).toEqual(["Fira Code"]);
  });

  it("reads palette = N=COLOR with decimal and prefixed indices, the last per index winning, and passes over a bad entry", () => {
    const { values } = fold("palette = 0=#1d1f21\npalette = 1 = #cc6666\npalette = 0x2=b5bd68\npalette = 0o3=#f0c674\npalette = 0b100=#81a2be\npalette = 1=#ff0000\npalette = 256=#ffffff\npalette = x=#ffffff\npalette = 5=\n");
    expect(values.colors.palette).toEqual({ "0": "#1d1f21", "1": "#ff0000", "2": "b5bd68", "3": "#f0c674", "4": "#81a2be" });
    expect(fold("palette = 1=#cc6666\npalette =\npalette = 2=#b5bd68\n").values.colors.palette).toEqual({ "2": "#b5bd68" });
  });

  it("reads a palette index with Zig's _ separators, as Ghostty's base-0 integer parse does", () => {
    expect(fold("palette = 1_0=#abcdef\npalette = 0X0F=#123456\n").values.colors.palette).toEqual({ "10": "#abcdef", "15": "#123456" });
  });

  it("names the other keys once each, keeping none of their values", () => {
    const { values } = fold("keybind = a=b\ncursor-style = bar\nkeybind = c=d\nwindow-padding-x = 4\nwindow-decoration\n");
    expect(values.others).toEqual(["keybind", "cursor-style", "window-padding-x", "window-decoration"]);
    expect(JSON.stringify(values)).not.toContain("window-padding-x = 4");
  });

  it("takes a key that names an Object property for any other key, setting nothing it inherits", () => {
    const { values } = fold("constructor = EXAMPLE\ntostring = x\n__proto__ = y\n");
    expect(values.others).toEqual(["constructor", "tostring"]);
    expect(Object.keys(values).sort()).toEqual(["colors", "fontFamily", "others", "unparsed"]);
    expect(JSON.stringify(values)).not.toContain("EXAMPLE");
  });

  it("counts a line whose key is no Ghostty key, and keeps none of its text", () => {
    const { values } = fold("-----BEGIN OPENSSH PRIVATE KEY-----\nOPENAI_API_KEY=sk-live\n{\"token\": \"x\"}\nroot:x:0:0:root:/root:/bin/bash\nFont-Size = 30\nfont-size = 12\n");
    expect([values.unparsed, values.others, values.fontSize]).toEqual([5, [], "12"]);
    expect(JSON.stringify(values)).not.toMatch(/BEGIN|OPENAI|sk-live|token|root:x|30/);
  });

  it("takes scrollback-limit as the older name of scrollback-limit-bytes", () => {
    expect(fold("scrollback-limit = 1000\n").values.scrollbackLimit).toBe("1000");
    expect(fold("scrollback-limit = 1000\nscrollback-limit-bytes = 2000\n").values.scrollbackLimit).toBe("2000");
  });

  it("queues config-file includes in order, resolved, a ? one optional, quoted or not, as Ghostty strips the quotes first", () => {
    expect(fold("config-file = themes/local\nconfig-file = ?machine/extra\nconfig-file = \"?odd name\"\n").includes).toEqual([
      { path: "/base/themes/local", optional: false },
      { path: "/base/machine/extra", optional: true },
      { path: "/base/odd name", optional: true },
    ]);
  });

  it("clears the whole include queue on an empty config-file, the entries other files queued included", () => {
    const queue: GhosttyInclude[] = [{ path: "/earlier", optional: false }];
    expect(fold("config-file = a\nconfig-file =\nconfig-file = b\n", false, queue).includes).toEqual([{ path: "/base/b", optional: false }]);
  });

  it("takes neither theme nor config-file from a theme file, as Ghostty ignores both there", () => {
    const { values, includes } = fold("theme = Other\nconfig-file = more\nbackground = #000000\n", true);
    expect(values.theme).toBeUndefined();
    expect(includes).toEqual([]);
    expect(values.colors.background).toBe("#000000");
  });
});

describe("ghosttyThemeNames", () => {
  it("reads one name, an absolute path, or a light and a dark name in either order", () => {
    expect(ghosttyThemeNames("Catppuccin Mocha")).toEqual({ name: "Catppuccin Mocha" });
    expect(ghosttyThemeNames("/home/me/themes/mine")).toEqual({ name: "/home/me/themes/mine" });
    expect(ghosttyThemeNames("light:Rose Pine Dawn,dark:Rose Pine")).toEqual({ dark: "Rose Pine", light: "Rose Pine Dawn" });
    expect(ghosttyThemeNames(" dark: Nord , light: Nord Light ")).toEqual({ dark: "Nord", light: "Nord Light" });
  });

  it("refuses a pair with one side, a side twice or an unknown side, and takes any colon for a pair, as Ghostty does", () => {
    expect(ghosttyThemeNames("light:Rose Pine Dawn")).toBeNull();
    expect(ghosttyThemeNames("/home/me/a:b")).toBeNull();
    expect(ghosttyThemeNames("dark:A,dark:B")).toBeNull();
    expect(ghosttyThemeNames("dim:A,dark:B")).toBeNull();
  });
});

describe("ghosttyInteger", () => {
  it("reads Zig's base-0 integers: decimal, 0x, 0o and 0b in either case, _ between digits; NaN for anything else", () => {
    expect(["10_000_000", "0x10", "0X10", "0o17", "0b101", " 42 "].map(ghosttyInteger)).toEqual([10_000_000, 16, 16, 15, 5, 42]);
    expect(["", "-1", "1.5", "0x", "ten", "unlimited"].map(ghosttyInteger).every(Number.isNaN)).toBe(true);
  });
});

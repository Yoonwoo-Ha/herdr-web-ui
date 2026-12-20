import { describe, expect, it } from "bun:test";
import {
  applyMacTitleBar,
  isMacTitleBarState,
  MAC_TITLE_BAR_HEIGHT,
  MAC_TITLE_BAR_INSET,
  MAC_TRAFFIC_LIGHT_POSITION,
  macTitleBarArgument,
  macTitleBarFromArgv,
  macTitleBarState,
  macTitleBarWindowOptions,
  type MacTitleBarRoot,
} from "./titleBar.ts";

function fakeRoot(): { root: MacTitleBarRoot; attrs: Map<string, string>; styles: Map<string, string> } {
  const attrs = new Map<string, string>();
  const styles = new Map<string, string>();
  const root: MacTitleBarRoot = {
    setAttribute(name, value) { attrs.set(name, value); },
    removeAttribute(name) { attrs.delete(name); },
    toggleAttribute(name, force) {
      const next = force ?? !attrs.has(name);
      if (next) attrs.set(name, "");
      else attrs.delete(name);
      return next;
    },
    style: {
      setProperty(name, value) { styles.set(name, value); },
      removeProperty(name) { styles.delete(name); },
    },
  };
  return { root, attrs, styles };
}

describe("macTitleBarWindowOptions", () => {
  it("enables hiddenInset with centered traffic lights on macOS only", () => {
    expect(macTitleBarWindowOptions("darwin")).toEqual({
      titleBarStyle: "hiddenInset",
      trafficLightPosition: MAC_TRAFFIC_LIGHT_POSITION,
    });
    expect(macTitleBarWindowOptions("linux")).toEqual({});
    expect(macTitleBarWindowOptions("win32")).toEqual({});
  });
});

describe("macTitleBarState", () => {
  it("keeps the title bar inset in normal windows and clears the traffic-light inset in full screen", () => {
    expect(macTitleBarState("darwin", false)).toEqual({
      height: MAC_TITLE_BAR_HEIGHT,
      inset: MAC_TITLE_BAR_INSET,
      showControls: true,
    });
    expect(macTitleBarState("darwin", true)).toEqual({
      height: MAC_TITLE_BAR_HEIGHT,
      inset: MAC_TITLE_BAR_INSET,
      showControls: false,
    });
    expect(macTitleBarState("linux", false)).toBeNull();
    expect(macTitleBarState("win32", false)).toBeNull();
  });
});

describe("applyMacTitleBar", () => {
  it("applies CSS custom properties, toggles window controls for full screen, and cleans up on null", () => {
    const { root, attrs, styles } = fakeRoot();
    applyMacTitleBar(root, macTitleBarState("darwin", false));
    expect(attrs.has("data-mac-title-bar")).toBe(true);
    expect(attrs.has("data-window-controls")).toBe(true);
    expect(styles.get("--mac-title-bar-h")).toBe(`${MAC_TITLE_BAR_HEIGHT}px`);
    expect(styles.get("--mac-title-bar-inset")).toBe(`${MAC_TITLE_BAR_INSET}px`);

    applyMacTitleBar(root, macTitleBarState("darwin", false), 0.5);
    expect(styles.get("--mac-title-bar-h")).toBe(`${MAC_TITLE_BAR_HEIGHT}px`);
    expect(styles.get("--mac-title-bar-inset")).toBe(`${MAC_TITLE_BAR_INSET * 2}px`);

    applyMacTitleBar(root, macTitleBarState("darwin", true));
    expect(attrs.has("data-mac-title-bar")).toBe(true);
    expect(attrs.has("data-window-controls")).toBe(false);

    applyMacTitleBar(root, null);
    expect(attrs.size).toBe(0);
    expect(styles.size).toBe(0);
  });
});

describe("macTitleBarFromArgv", () => {
  it("reads back the state main passes in the window's arguments", () => {
    const state = macTitleBarState("darwin", false);
    expect(macTitleBarFromArgv(["electron", "--type=renderer", ...macTitleBarArgument(state)])).toEqual(state);
    expect(macTitleBarArgument(null)).toEqual([]);
    expect(macTitleBarFromArgv(["electron", "--type=renderer"])).toBeNull();
    expect(macTitleBarFromArgv(["--ovis-titlebar={not json"])).toBeNull();
    expect(macTitleBarFromArgv([`--ovis-titlebar=${JSON.stringify({ height: 0, inset: 66, showControls: true })}`])).toBeNull();
  });
});

describe("isMacTitleBarState", () => {
  it("accepts only well-formed title bar state payloads", () => {
    expect(isMacTitleBarState({ height: 42, inset: 66, showControls: true })).toBe(true);
    expect(isMacTitleBarState(null)).toBe(false);
    expect(isMacTitleBarState({ height: 0, inset: 66, showControls: true })).toBe(false);
    expect(isMacTitleBarState({ height: 42, inset: -1, showControls: true })).toBe(false);
    expect(isMacTitleBarState({ height: 42, inset: 66, showControls: "yes" })).toBe(false);
  });
});

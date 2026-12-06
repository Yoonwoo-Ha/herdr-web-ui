import { describe, expect, it } from "bun:test";

import { foldRailOf, foldRailPlatform } from "./foldRail.ts";

// safe areas as the iOS 27.2 simulator reports them to the app's web view
const none = { top: 0, right: 0, bottom: 0, left: 0 };
const coverUpright = { ...none, right: 84, bottom: 34 };
const openLandscape = { ...none, right: 84, bottom: 34 };
const openPortrait = { ...none, top: 82, bottom: 34 };
const iphoneSideways = { ...none, left: 62, right: 62, bottom: 20 };
const iphoneUpright = { ...none, top: 62, bottom: 34 };
const ipad = { ...none, top: 24, bottom: 20 };

describe("where the foldable iPhone's status bar band is", () => {
  it("is the side column on the cover display, which the app calls compact", () => {
    expect(foldRailOf(coverUpright, false, true)).toEqual({ side: "right", band: 84, cover: true });
    expect(foldRailOf(coverUpright, false, false)).toEqual({ side: "right", band: 84, cover: true });
  });

  it("is the side column on the open display in landscape, on whichever side the island is", () => {
    expect(foldRailOf(openLandscape, true, false)).toEqual({ side: "right", band: 84, cover: false });
    expect(foldRailOf({ ...none, left: 84, bottom: 34 }, true, false)).toEqual({ side: "left", band: 84, cover: false });
  });

  it("is the top band on the open display in portrait", () => {
    expect(foldRailOf(openPortrait, true, true)).toEqual({ side: "top", band: 82, cover: false });
  });

  it("tells the cover display by the window standing upright where no app says the width", () => {
    expect(foldRailOf(coverUpright, null, true)).toEqual({ side: "right", band: 84, cover: true });
    expect(foldRailOf(openLandscape, null, false)).toEqual({ side: "right", band: 84, cover: false });
  });

  it("leaves the top band out where no app says the window is wide", () => {
    expect(foldRailOf(openPortrait, null, true)).toBeNull();
  });
});

describe("every other device keeps its header", () => {
  it("an iPhone held sideways, whose island's inset stands at both sides", () => {
    expect(foldRailOf(iphoneSideways, false, false)).toBeNull();
    expect(foldRailOf(iphoneSideways, true, false)).toBeNull();
    expect(foldRailOf(iphoneSideways, null, false)).toBeNull();
  });

  it("an iPhone held upright, whose island's band is the compact width's", () => {
    expect(foldRailOf(iphoneUpright, false, true)).toBeNull();
    expect(foldRailOf(iphoneUpright, null, true)).toBeNull();
  });

  it("an iPad, whose status bar is too short to hold a button", () => {
    expect(foldRailOf(ipad, true, true)).toBeNull();
    expect(foldRailOf(ipad, true, false)).toBeNull();
  });

  it("an Android phone, whose camera cutout or button bar may stand at one side in landscape", () => {
    expect(foldRailPlatform({ userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36", maxTouchPoints: 5 })).toBe(false);
    expect(foldRailPlatform({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)", maxTouchPoints: 5 })).toBe(true);
    expect(foldRailPlatform({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", maxTouchPoints: 0 })).toBe(false);
  });

  it("a screen with no safe area, or a side inset too narrow for a button", () => {
    expect(foldRailOf(none, true, false)).toBeNull();
    expect(foldRailOf({ ...none, right: 20 }, false, true)).toBeNull();
  });
});

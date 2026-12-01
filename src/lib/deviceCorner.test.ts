import { describe, expect, test } from "bun:test";
import { iosDeviceCornerRadius, type DeviceCornerInput } from "./deviceCorner.ts";

const base: DeviceCornerInput = {
  iphone: true,
  screenWidth: 393,
  screenHeight: 852,
  dpr: 3,
  safeAreaBottom: 34,
  safeAreaLeft: 0,
  safeAreaRight: 0,
  portrait: true,
  pageScale: 1,
};

describe("iosDeviceCornerRadius", () => {
  test("returns the display corner radius for modern Face ID iPhones in portrait", () => {
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 440, screenHeight: 956 })).toBe(62);
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 402, screenHeight: 874 })).toBe(62);
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 420, screenHeight: 912 })).toBe(62);
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 430, screenHeight: 932 })).toBe(55);
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 393, screenHeight: 852 })).toBe(55);
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 428, screenHeight: 926 })).toBe(53.33);
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 390, screenHeight: 844 })).toBe(47.33);
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 360, screenHeight: 780 })).toBe(44);
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 375, screenHeight: 812 })).toBe(39);
  });

  test("distinguishes 414x896 @2x (XR/11) from @3x (XS Max/11 Pro Max)", () => {
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 414, screenHeight: 896, dpr: 2 })).toBe(41.5);
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 414, screenHeight: 896, dpr: 3 })).toBe(39);
  });

  test("returns null for non-iPhones, square-screen iPhones, landscape, or no bottom safe area", () => {
    expect(iosDeviceCornerRadius({ ...base, iphone: false })).toBeNull();
    expect(iosDeviceCornerRadius({ ...base, portrait: false })).toBeNull();
    expect(iosDeviceCornerRadius({ ...base, safeAreaBottom: 0 })).toBeNull();
    expect(iosDeviceCornerRadius({ ...base, safeAreaLeft: 59, safeAreaRight: 59 })).toBeNull();
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 375, screenHeight: 667, dpr: 2 })).toBeNull();
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 414, screenHeight: 736, dpr: 3 })).toBeNull();
  });

  test("converts points to CSS pixels under Safari page zoom", () => {
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 402, screenHeight: 874, pageScale: 1.25 })).toBe(49.6);
  });

  test("falls back to the modern Face ID radius for Display Zoom or newer screen sizes", () => {
    expect(iosDeviceCornerRadius({ ...base, screenWidth: 320, screenHeight: 693 })).toBe(55);
  });
});

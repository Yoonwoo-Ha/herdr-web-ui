import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { desktopAppIconPath, desktopIconPath, desktopIconTone, isTemplateTrayIcon, latestRefresh, parseWindowsSystemLightTheme, trayIconSize } from "./desktopIcon.ts";

describe("parseWindowsSystemLightTheme", () => {
  it("parses REG_DWORD hex values from reg query output", () => {
    const dark = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize\r\n    SystemUsesLightTheme    REG_DWORD    0x0\r\n";
    const light = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize\r\n    SystemUsesLightTheme    REG_DWORD    0x1\r\n";
    expect(parseWindowsSystemLightTheme(dark)).toBe(false);
    expect(parseWindowsSystemLightTheme(light)).toBe(true);
  });

  it("returns null when the registry value is absent or unreadable", () => {
    expect(parseWindowsSystemLightTheme("")).toBeNull();
    expect(parseWindowsSystemLightTheme("ERROR: The system was unable to find the specified registry key or value.")).toBeNull();
  });
});

describe("desktopIconTone", () => {
  it("uses dark ink on macOS so template tray icons invert cleanly for light and dark menu bars", () => {
    expect(desktopIconTone({ platform: "darwin", systemLightTheme: false, shouldUseDarkColors: true })).toBe("dark");
    expect(desktopIconTone({ platform: "darwin", systemLightTheme: true, shouldUseDarkColors: false })).toBe("dark");
  });

  it("prefers Windows SystemUsesLightTheme over app dark mode so Custom mode taskbars stay legible", () => {
    expect(desktopIconTone({ platform: "win32", systemLightTheme: false, shouldUseDarkColors: false })).toBe("light");
    expect(desktopIconTone({ platform: "win32", systemLightTheme: true, shouldUseDarkColors: true })).toBe("dark");
  });

  it("falls back to shouldUseDarkColors on Windows and Linux when no shell theme is reported", () => {
    expect(desktopIconTone({ platform: "win32", systemLightTheme: null, shouldUseDarkColors: true })).toBe("light");
    expect(desktopIconTone({ platform: "win32", systemLightTheme: null, shouldUseDarkColors: false })).toBe("dark");
    expect(desktopIconTone({ platform: "linux", systemLightTheme: null, shouldUseDarkColors: true })).toBe("light");
    expect(desktopIconTone({ platform: "linux", systemLightTheme: null, shouldUseDarkColors: false })).toBe("dark");
  });
});

describe("latestRefresh", () => {
  it("drops an older answer that arrives after a newer refresh started", async () => {
    const answers: ((value: boolean) => void)[] = [];
    const applied: boolean[] = [];
    const refresh = latestRefresh(() => new Promise<boolean>((resolve) => answers.push(resolve)), (value) => applied.push(value));
    const older = refresh();
    const newer = refresh();
    answers[1]!(true);
    await newer;
    answers[0]!(false);
    await older;
    expect(applied).toEqual([true]);
  });

  it("applies each answer when refreshes do not overlap", async () => {
    const applied: boolean[] = [];
    const values = [false, true];
    const refresh = latestRefresh(async () => values.shift()!, (value) => applied.push(value));
    await refresh();
    await refresh();
    expect(applied).toEqual([false, true]);
  });
});

describe("desktopIconPath and tray helpers", () => {
  it("resolves packaged resources and development asset paths for color app icons", () => {
    expect(desktopAppIconPath({ packaged: true, resourcesPath: "/app/resources", appPath: "/app/asar" })).toBe(join("/app/resources", "icon.png"));
    expect(desktopAppIconPath({ packaged: false, resourcesPath: "/ignored", appPath: "/repo/apps/desktop" })).toBe(join("/repo/apps/desktop/assets", "icon-only.png"));
  });

  it("resolves packaged resources and development asset paths for monochrome tray icons", () => {
    expect(desktopIconPath({ packaged: true, resourcesPath: "/app/resources", appPath: "/app/asar", tone: "light" })).toBe(join("/app/resources", "icon-mono-light.png"));
    expect(desktopIconPath({ packaged: true, resourcesPath: "/app/resources", appPath: "/app/asar", tone: "dark" })).toBe(join("/app/resources", "icon-mono-dark.png"));
    expect(desktopIconPath({ packaged: false, resourcesPath: "/ignored", appPath: "/repo/apps/desktop", tone: "light" })).toBe(join("/repo/apps/desktop/assets", "icon-mono-light.png"));
  });

  it("uses template 18px tray icons on macOS and 24px icons elsewhere", () => {
    expect(trayIconSize("darwin")).toBe(18);
    expect(trayIconSize("win32")).toBe(24);
    expect(trayIconSize("linux")).toBe(24);
    expect(isTemplateTrayIcon("darwin")).toBe(true);
    expect(isTemplateTrayIcon("win32")).toBe(false);
    expect(isTemplateTrayIcon("linux")).toBe(false);
  });
});

import { mock } from "bun:test";

/** Stands in for Electron, whose package is a path to its program where no app runs: what a part takes from it as it is loaded. */
export const electron = {
  app: { isPackaged: false, getLoginItemSettings: () => ({ openAtLogin: false }), setLoginItemSettings: () => {} }, autoUpdater: { on: () => {} }, BrowserWindow: class {}, Menu: {}, nativeTheme: { shouldUseDarkColors: false }, screen: {}, Tray: class {},
  nativeImage: {}, Notification: class { static isSupported = (): boolean => false; }, clipboard: {}, shell: {},
};
await mock.module("electron", () => electron);

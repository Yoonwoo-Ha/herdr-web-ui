import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { app } from "electron";
import type { Env } from "../../cli/setup/places.ts";
import { ownImage } from "./appimage.ts";

/** Linux has a file for each program that opens at sign-in. */
export const loginFile = (env: Env): string => join(env["XDG_CONFIG_HOME"] || join(env["HOME"] || homedir(), ".config"), "autostart", "ovis-app.desktop");
/** The words of `Exec` stand in quotes, in which four signs mean something more (Desktop Entry Specification). */
const quoted = (word: string): string => `"${word.replace(/["`$\\]/g, "\\$&").replaceAll("\\", "\\\\").replaceAll("%", "%%")}"`;
export const loginEntry = (program: string, word: string): string => `[Desktop Entry]\nType=Application\nName=Ovis\nIcon=ovis\nExec=${quoted(program)} ${word}\nX-GNOME-Autostart-enabled=true\n`;

/** Whether the app opens in the tray once somebody signs in to this PC. Ovis itself starts then in any case. */
export const opensAtLogin = (env: Env, word: string): boolean => process.platform === "linux" ? existsSync(loginFile(env)) : app.getLoginItemSettings({ args: [word] }).openAtLogin;
export function openAtLogin(is: boolean, env: Env, word: string): void {
  if (process.platform !== "linux") { app.setLoginItemSettings({ openAtLogin: is, args: [word] }); return; }
  const file = loginFile(env);
  if (!is) { rmSync(file, { force: true }); return; }
  mkdirSync(dirname(file), { recursive: true });
  // an AppImage runs from a folder that is another one each time
  writeFileSync(file, loginEntry(ownImage(process.env, process.execPath)?.file ?? process.execPath, word));
}

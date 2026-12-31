import type { Env } from "../../cli/setup/places.ts";
import { ofImage, ownImage } from "./appimage.ts";

/** The lists that an AppImage's AppRun puts its own folders in front of. */
const APPIMAGE_LISTS = ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"];

/**
 * What the programs that the app starts are told: the environment of whoever opened it, without what Electron and an
 * AppImage add for themselves. Ovis and its terminals go on without the app, and an AppImage's folder goes away with it.
 * Only this app's own (`execPath` in it): what another AppImage, from which the app was opened, says stays.
 */
export function childEnv(base: Env, execPath: string = process.execPath): Record<string, string> {
  const env = { ...base };
  for (const name of ["ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ATTACH_CONSOLE", "CHROME_DESKTOP", "ORIGINAL_XDG_CURRENT_DESKTOP"]) delete env[name];
  const image = ownImage(base, execPath);
  if (image) {
    const isOwn = ofImage(image.folder);
    for (const name of ["APPDIR", "APPIMAGE", "ARGV0", "OWD", "APPIMAGE_SILENT_INSTALL"]) delete env[name];
    for (const name of APPIMAGE_LISTS) {
      const kept = env[name]?.split(":").filter((entry) => !isOwn(entry));
      if (kept?.some((entry) => entry !== "")) env[name] = kept.join(":"); else delete env[name];
    }
  }
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

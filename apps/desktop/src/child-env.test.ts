import { expect, it } from "bun:test";
import { childEnv } from "./child-env.ts";

it("keeps an AppImage's own folder out of what Ovis and its terminals are told", () => {
  const mount = "/tmp/.mount_OvisAb", given = { APPDIR: `${mount}/`, APPIMAGE: "/home/me/Ovis.AppImage", ARGV0: "Ovis", OWD: "/home/me", PATH: `${mount}/usr/bin:/usr/bin:/bin`, LD_LIBRARY_PATH: `${mount}/usr/lib`, XDG_DATA_DIRS: `${mount}/usr/share:/usr/share`, HOME: "/home/me" };
  expect(childEnv(given, `${mount}/ovis`)).toEqual({ PATH: "/usr/bin:/bin", XDG_DATA_DIRS: "/usr/share", HOME: "/home/me" });
  // it was only opened from another one, which is as any other program
  expect(childEnv(given, "/opt/Ovis/ovis")).toEqual(given);
});

it("passes on nothing of Electron's own, nor a name with no value", () => {
  expect(childEnv({ ELECTRON_RUN_AS_NODE: "1", CHROME_DESKTOP: "ovis.desktop", HC_SESSION: "work", EMPTY: undefined }, "/opt/Ovis/ovis")).toEqual({ HC_SESSION: "work" });
});

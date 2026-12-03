import { expect, it } from "bun:test";
import { ownBrowsers, ownBrowsersStatus } from "./own.ts";

/** a PC whose disk has only `paths` */
const disk = (...paths: string[]) => (path: string) => paths.includes(path);

it("finds the browsers installed where each platform keeps their data, and which are open to agents", () => {
  const mac = "/Users/p/Library/Application Support";
  expect(ownBrowsers("darwin", { HOME: "/Users/p" }, disk(`${mac}/Google/Chrome`, `${mac}/Citro Labs/ego lite`, `${mac}/Citro Labs/ego lite/DevToolsActivePort`))).toEqual([
    { id: "chrome", name: "Chrome", portFile: `${mac}/Google/Chrome/DevToolsActivePort`, open: false },
    { id: "ego", name: "ego lite", portFile: `${mac}/Citro Labs/ego lite/DevToolsActivePort`, open: true },
  ]);
  expect(ownBrowsers("linux", { HOME: "/home/p" }, disk("/home/p/.config/BraveSoftware/Brave-Browser"))).toEqual([
    { id: "brave", name: "Brave", portFile: "/home/p/.config/BraveSoftware/Brave-Browser/DevToolsActivePort", open: false },
  ]);
  expect(ownBrowsers("linux", { HOME: "/home/p", XDG_CONFIG_HOME: "/cfg" }, disk("/cfg/google-chrome")).map((found) => found.portFile)).toEqual(["/cfg/google-chrome/DevToolsActivePort"]);
  expect(ownBrowsers("win32", { LOCALAPPDATA: "C:\\Users\\p\\AppData\\Local" }, disk("C:\\Users\\p\\AppData\\Local\\Microsoft\\Edge\\User Data")).map((found) => found.portFile))
    .toEqual(["C:\\Users\\p\\AppData\\Local\\Microsoft\\Edge\\User Data\\DevToolsActivePort"]);
});

it("finds none where the platform has no place for them, and ego lite only on a Mac", () => {
  expect(ownBrowsers("darwin", {}, () => true)).toEqual([]);
  expect(ownBrowsers("freebsd", { HOME: "/home/p" }, () => true)).toEqual([]);
  expect(ownBrowsers("linux", { HOME: "/home/p" }, () => true).map((found) => found.id)).not.toContain("ego");
});

it("tells Settings each one as connected, open to agents, or still to be opened to them", () => {
  const found = [
    { id: "chrome", name: "Chrome", portFile: "/c", open: true },
    { id: "edge", name: "Edge", portFile: "/e", open: true },
    { id: "brave", name: "Brave", portFile: "/b", open: false },
  ] as const;
  expect(ownBrowsersStatus(found, "chrome", "chrome")).toEqual({ chosen: "chrome", browsers: [
    { id: "chrome", name: "Chrome", state: "connected" }, { id: "edge", name: "Edge", state: "ready" }, { id: "brave", name: "Brave", state: "needs_step" },
  ] });
});

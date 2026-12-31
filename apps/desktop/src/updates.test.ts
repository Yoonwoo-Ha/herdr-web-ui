import { afterAll, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import "./electron.test-helpers.ts";

const { childEnv } = await import("./child-env.ts"), { debCommand, feedIn, putInPlace, wayOf } = await import("./updates.ts");

it("replaces itself only where it can, and by the way that it came", () => {
  const of = (more: Partial<Parameters<typeof wayOf>[0]>) => wayOf({ packaged: true, env: {}, platform: "linux", hasFeed: true, linuxPackage: null, execPath: "/opt/Ovis/ovis", writable: () => true, ...more });
  const image = { env: { APPIMAGE: "/home/me/Ovis.AppImage", APPDIR: "/tmp/.mount_a/" }, execPath: "/tmp/.mount_a/ovis" };
  expect([of({ platform: "darwin" }), of({ platform: "win32" }), of({ linuxPackage: "deb" }), of(image)]).toEqual([{ way: "own" }, { way: "own" }, { way: "deb" }, { way: "appimage" }]);
  // opened from another AppImage, whose file is not this app's to write over
  expect(of({ env: image.env, linuxPackage: "deb" })).toEqual({ way: "deb" });
  for (const none of [of({ env: { OVIS_UPDATES: " Off " } }), of({ packaged: false }), of({ hasFeed: false }), of({}), of({ ...image, writable: () => false })]) expect(none).toHaveProperty("off");
});

it("asks apt for one file whose name says nothing to a shell", () => {
  expect(debCommand("/home/me/it's.deb", true).at(-1)).toBe("/home/me/it\\'\\''s.deb");
  expect(debCommand("/home/me/it's.deb", false).at(-1)).toBe("/home/me/it\\'s.deb");
});

it("looks elsewhere only where that is said, and over https", () => {
  expect(["https://127.0.0.1:18445/", " https://example.com/of/it ", "http://127.0.0.1:18445/", "nowhere", "", undefined].map((url) => feedIn({ OVIS_UPDATE_URL: url }))).toEqual(["https://127.0.0.1:18445/", "https://example.com/of/it", null, null, null, null]);
});

const LISTS = ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"] as const;
/** Where the runtime of an AppImage puts it: a folder of its own at each start, by six signs of its own choice or by what is in it. */
const mount = fc.oneof(fc.stringMatching(/^[A-Za-z0-9]{6}$/).map((end) => `/tmp/.mount_Ovis-l${end}`), fc.stringMatching(/^[0-9a-f]{32}$/).map((hash) => `/tmp/appimage_extracted_${hash}`));
/** What the AppRun of electron-builder adds as it starts the program in it. */
const run = (env: Record<string, string>, folder: string): Record<string, string> => ({
  ...env, APPIMAGE: "/home/me/Ovis-linux-x64.AppImage", APPDIR: folder, ARGV0: "Ovis", OWD: "/home/me",
  PATH: [folder, `${folder}/usr/sbin`, env["PATH"]].filter(Boolean).join(":"), LD_LIBRARY_PATH: [`${folder}/usr/lib`, env["LD_LIBRARY_PATH"]].filter(Boolean).join(":"),
  XDG_DATA_DIRS: [`${folder}/usr/share/`, env["XDG_DATA_DIRS"]].filter(Boolean).join(":"), GSETTINGS_SCHEMA_DIR: [`${folder}/usr/share/glib-2.0/schemas`, env["GSETTINGS_SCHEMA_DIR"]].filter(Boolean).join(":"),
});
/** What somebody has there themselves, and what a terminal adds that is another AppImage. */
const own = fc.constantFrom("/usr/bin", "/bin", "/home/me/.local/bin", "/opt/tools/bin", "/tmp/.mount_Ghosttab12CD/usr/bin", "/tmp/mine/bin");
const given = fc.record(Object.fromEntries(LISTS.map((name) => [name, fc.uniqueArray(own, { minLength: 1, maxLength: 4 }).map((entries) => entries.join(":"))])) as Record<typeof LISTS[number], fc.Arbitrary<string>>, { requiredKeys: [] });

it("hands on what somebody opened the app with, however often it was replaced and started again since, and knows by its own environment that it is an AppImage (#8934)", () => {
  fc.assert(fc.property(given, fc.array(mount, { minLength: 1, maxLength: 4 }), (before, mounts) => {
    // the updater of 0.5 hands on all that it has itself
    const env = mounts.reduce((all, folder, n) => run(n === 0 ? all : { ...all, APPIMAGE_SILENT_INSTALL: "true" }, folder), { HOME: "/home/me", ...before } as Record<string, string>), execPath = `${mounts.at(-1)!}/ovis`;
    // a folder of the same kind and one of the other may both stand there, which no real update brings about
    fc.pre(new Set(mounts.map((folder) => folder.includes("extracted"))).size === 1);
    expect(childEnv(env, execPath)).toEqual({ HOME: "/home/me", ...before });
    const way = (own: Record<string, string>): object => wayOf({ packaged: true, env: own, platform: "linux", hasFeed: true, linuxPackage: null, execPath, writable: () => true });
    expect([way(env), "off" in way(childEnv(env, execPath))]).toEqual([{ way: "appimage" }, true]);
  }));
});

const root = mkdtempSync(join(tmpdir(), "ovis-update-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let made = 0;
it("leaves the old app or the new one where the app was, whole, and never none (#8934)", () => {
  fc.assert(fc.property(fc.constantFrom("fits", "no folder", "nothing downloaded"), fc.string(), fc.string(), (how, before, after) => {
    const folder = join(root, String(++made)), to = join(folder, how === "no folder" ? "gone" : "", "Ovis.AppImage"), from = join(folder, "pending");
    mkdirSync(folder);
    if (how !== "no folder") writeFileSync(to, before);
    if (how !== "nothing downloaded") writeFileSync(from, after);
    if (how === "fits") putInPlace(from, to); else expect(() => putInPlace(from, to)).toThrow();
    if (how === "no folder") expect([existsSync(to), readFileSync(from, "utf8")]).toEqual([false, after]);
    else expect([readFileSync(to, "utf8"), readdirSync(folder)]).toEqual([how === "fits" ? after : before, ["Ovis.AppImage"]]);
  }), { numRuns: 60 });
});

import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv, linkServeCommand, type Look, spawnLinkServe } from "./link-serve.ts";

const home = join("/", "home", "u");
const skill = (name: string) => join(home, ".agents", "skills", name, "scripts", "cli.ts");
const script = skill("fap-drivers");
const renamed = skill("omo-harness");
const bunIn = (folder: string) => join(folder, process.platform === "win32" ? "bun.exe" : "bun");
const pathOf = (...folders: string[]) => folders.join(delimiter);
const disk = (files: string[], executables: string[] = []): Look => ({ isFile: (path) => files.includes(path), isExecutable: (path) => executables.includes(path) });

describe("linkServeCommand", () => {
  it("runs the installed skill's link serve under the first executable bun on PATH, never the server's own executable", () => {
    const usr = join("/", "usr", "bin");
    expect(linkServeCommand({ PATH: pathOf("relative", join("/", "opt", "bun", "bin"), usr) }, home, disk([script], [bunIn(usr)])))
      .toEqual({ argv: [bunIn(usr), script, "link", "serve"] });
  });

  it("looks in ~/.bun/bin and ~/.local/bin after PATH, and skips a relative PATH entry", () => {
    const local = join(home, ".local", "bin");
    expect(linkServeCommand({ PATH: "bin" }, home, disk([script], [bunIn("bin"), bunIn(local)]))).toEqual({ argv: [bunIn(local), script, "link", "serve"] });
  });

  it("runs fap-drivers when both it and omo-harness, its name before the rename, are installed, and omo-harness when only it is", () => {
    const usr = join("/", "usr", "bin");
    expect(linkServeCommand({ PATH: usr }, home, disk([renamed, script], [bunIn(usr)]))).toEqual({ argv: [bunIn(usr), script, "link", "serve"] });
    expect(linkServeCommand({ PATH: usr }, home, disk([renamed], [bunIn(usr)]))).toEqual({ argv: [bunIn(usr), renamed, "link", "serve"] });
  });

  it("says why there is no command: neither skill's file, or no executable bun", () => {
    const usr = join("/", "usr", "bin");
    expect(linkServeCommand({ PATH: usr }, home, disk([], [bunIn(usr)]))).toEqual({ reason: "not_installed", detail: script });
    expect(linkServeCommand({ PATH: usr }, home, disk([script]))).toEqual({ reason: "runtime_missing" });
  });

  it("takes a JSON list of words from OVIS_FAP_LINK_COMMAND, and answers bad_command for anything else, an empty value included", () => {
    expect(linkServeCommand({ OVIS_FAP_LINK_COMMAND: "[\"ssh\",\"box\",\"link-serve\"]" }, home, disk([]))).toEqual({ argv: ["ssh", "box", "link-serve"] });
    for (const bad of ["", "\"bun\"", "[]", "[1]", "[\"\"]", "not json"]) {
      expect(linkServeCommand({ OVIS_FAP_LINK_COMMAND: bad }, home, disk([script], ["/usr/bin/bun"]))).toMatchObject({ reason: "bad_command" });
    }
  });
});

describe("childEnv", () => {
  it("pins the server's current core without passing its environment or device access", () => {
    const env = { HC_SOCKET: "/other", OVIS_HC_ENV: "private", OVIS_DEVICE_TOKEN: "private" };
    expect(childEnv(env, "/served")).toEqual({ HC_SOCKET: "/served" });
    expect(childEnv(env, null)).toEqual({ HC_SOCKET: "/other" });
    expect(childEnv({ HC_SOCKET: "/chosen", OVIS_FAP_LINK_COMMAND: '["custom"]' }, "/served")["HC_SOCKET"]).toBe("/chosen");
  });

  it("hands the child neither the bridge token nor the window's secret", () => {
    expect(childEnv({ OVIS_TOKEN: "t", OVIS_WINDOW_SECRET: "w", PATH: "/usr/bin", HOME: "/home/u" })).toEqual({ PATH: "/usr/bin", HOME: "/home/u" });
  });

  it("is what a spawned child sees when no environment is named", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fap-env-"));
    const record = join(dir, "record.ndjson");
    const saved = { token: process.env["OVIS_TOKEN"], secret: process.env["OVIS_WINDOW_SECRET"] };
    process.env["OVIS_TOKEN"] = "bridge-token";
    process.env["OVIS_WINDOW_SECRET"] = "window-secret";
    process.env["FAKE_RECORD"] = record;
    try {
      const child = spawnLinkServe([process.execPath, fileURLToPath(new URL("./link-serve.fake.ts", import.meta.url))], { cwd: dir });
      if ("reason" in child) throw new Error(child.detail);
      await child.close();
      await child.exited;
      const seen = JSON.parse(readFileSync(record, "utf8").split("\n")[0] ?? "{}") as { env: string[] };
      expect(seen.env).toContain("FAKE_RECORD");
      expect(seen.env).not.toContain("OVIS_TOKEN");
      expect(seen.env).not.toContain("OVIS_WINDOW_SECRET");
    } finally {
      for (const [name, value] of [["OVIS_TOKEN", saved.token], ["OVIS_WINDOW_SECRET", saved.secret], ["FAKE_RECORD", undefined]] as const) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

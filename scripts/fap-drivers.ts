#!/usr/bin/env bun
/** Public FAP host setup. Install, update and smoke verify the public archive before extracting it. */
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { linkServeCommand } from "../apps/host/services/fap/link-serve.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";

const REVISION = "a0773849d78db2f6fbf7f8a40df985afed7bef61";
const ARCHIVE = {
  url: `https://codeload.github.com/sisyphuslabs/fap-drivers/tar.gz/${REVISION}`,
  sha256: "a292b6db10d8c82a71e704d0ce74ed2d6927f3f25fbd989f7c32afc5e256736e",
};
const SCHEMA = {
  url: "https://raw.githubusercontent.com/sisyphuslabs/fap/2b7c5e74772d26a0bc75677ec998aa243874b28b/schema/ops.json",
  sha256: "73dcb21cf99a74ba08a35520c85170648568c649c06276855f54dd157ffbbd57",
};

type Env = Readonly<Record<string, string | undefined>>;
const skillAt = (home: string) => join(home, ".agents", "skills", "fap-drivers");
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });

/** Resolve as the bridge would without executing a configured command or printing its arguments. */
export function diagnose(home: string, env: Env) {
  const command = linkServeCommand(env, home);
  const legacy = join(home, ".agents", "skills", "omo-harness");
  const source = env["OVIS_FAP_LINK_COMMAND"] !== undefined ? "override"
    : "argv" in command && command.argv[1] === join(legacy, "scripts", "cli.ts") ? "legacy"
    : present(skillAt(home)) ? "fap-drivers" : present(legacy) ? "legacy" : "none";
  return { source, status: "reason" in command ? command.reason : "configured", pinnedRevision: REVISION };
}

async function verified(pin: typeof ARCHIVE, download: (url: string) => Promise<Response>) {
  const response = await download(pin.url);
  if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}).`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== pin.sha256) throw new Error(`Checksum mismatch for ${pin.url}`);
  return bytes;
}

const downloadPublic = (url: string) => fetch(url, { redirect: "error", signal: AbortSignal.timeout(60_000) });

/** Only follow an existing link created by the Ovis installer. Keep its old tree for rollback. */
function managed(home: string, env: Env): string {
  const link = skillAt(home);
  if (env["OVIS_FAP_LINK_COMMAND"] === undefined && lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) {
    const path = readlinkSync(link);
    if (dirname(path) === join(home, ".local", "share", "ovis") && /^fap-drivers-[0-9a-f]{40}-[a-zA-Z0-9]+$/.test(basename(path))
      && lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return path;
  }
  throw new Error("Only an Ovis-managed skill can be updated. Kept the current setup.");
}

/** Publish only a finished tree. Install never replaces anything. */
export async function install(home: string, env: Env, download = downloadPublic, bunVersion = Bun.version, update = false): Promise<string> {
  if (process.platform === "win32") throw new Error("The pinned FAP host requires Linux or macOS.");
  const destination = skillAt(home);
  const previous = update ? managed(home, env) : undefined;
  if (!update && diagnose(home, env).source !== "none") throw new Error("Existing skill or override found. Kept the current setup.");
  if (!Bun.semver.satisfies(bunVersion, ">=1.5.0")) throw new Error("The pinned FAP host requires Bun 1.5.0 or newer.");
  const archive = await verified(ARCHIVE, download);
  const base = join(home, ".local", "share", "ovis");
  mkdirSync(base, { recursive: true });
  const source = mkdtempSync(join(base, `fap-drivers-${REVISION}-`));
  try {
    const unpack = Bun.spawnSync(["tar", "-xzf", "-", "--strip-components=1", "-C", source], {
      stdin: archive, env: { PATH: "/usr/bin:/bin" }, timeout: 30_000,
    });
    if (unpack.exitCode !== 0 || !["cli", "sdk", "borrow", "hc"].every(name => statSync(join(source, "scripts", name + ".ts")).isFile())) throw new Error("Could not unpack the verified FAP host.");
    mkdirSync(dirname(destination), { recursive: true });
    if (previous) {
      const pending = destination + "." + crypto.randomUUID();
      symlinkSync(source, pending);
      try {
        if (managed(home, env) !== previous) throw new Error("The skill link changed during the update.");
        renameSync(pending, destination);
      } catch (error) { unlinkSync(pending); throw error; }
    } else symlinkSync(source, destination);
    return source;
  } catch (error) {
    rmSync(source, { recursive: true, force: true });
    throw error;
  }
}

async function smoke(tasks: boolean) {
  refuseHeavyHere("the public FAP host check");
  if (process.platform !== "linux") throw new Error("Run the FAP check in an isolated Linux VM.");
  const native = process.env["OVIS_FAP_NATIVE"] === "1";
  const hc = native ? process.env["OVIS_HC_BIN"] || Bun.which("herdr-core") || Bun.which("hc") : undefined;
  if (native && !hc) throw new Error("The native SDK check needs herdr-core or OVIS_HC_BIN.");
  const herdr = tasks ? process.env["OVIS_HERDR_BIN"] || Bun.which("herdr") : null;
  if (tasks && !herdr) throw new Error("The task check needs herdr on PATH or OVIS_HERDR_BIN.");
  const root = mkdtempSync(join(tmpdir(), "ovis-fap-"));
  try {
    const home = join(root, "home");
    const bin = join(root, "bin");
    const cwd = join(root, "work");
    mkdirSync(bin);
    mkdirSync(cwd);
    const source = await install(home, {});
    writeFileSync(join(root, "ops.json"), await verified(SCHEMA, downloadPublic));
    symlinkSync(process.execPath, join(bin, "bun"));
    for (const name of ["agy", "codex", "claude"]) {
      const fixture = join(source, "scripts", "tests", "support", `fake-${name}.ts`);
      if (!statSync(fixture).isFile()) throw new Error(`No fixture for ${name}`);
      symlinkSync(fixture, join(bin, name));
    }
    const config = join(home, ".config", "fap-drivers");
    mkdirSync(join(config, "drivers"), { recursive: true });
    writeFileSync(join(config, "access.json"), JSON.stringify({ access: "operate", preset_ceiling: "read-only" }));
    writeFileSync(join(config, "drivers", "asking.json"), JSON.stringify({
      fap: 1, id: "asking", label: "Test approval", wire: "acp",
      command: ["bun", join(source, "scripts", "tests", "support", "fake-acp.ts")],
      acp: { versions: [1], presets: { "read-only": {} } },
    }));
    const fixture = JSON.stringify({ caps: { loadSession: true }, script: [{ send: {
      id: "permission", method: "session/request_permission", params: {
        sessionId: "$sessionId", toolCall: { toolCallId: "permission", title: "Fixture", kind: "execute" },
        options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }],
      },
    } }] });
    // A new process boots the host with a private home, fresh sockets and a closed set of environment variables.
    const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "fap-drivers-smoke.ts")], {
      cwd, stdin: "ignore", stdout: "inherit", stderr: "inherit", timeout: 150_000,
      env: {
        HOME: home, PATH: bin + ":/usr/bin:/bin", XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".local", "state"),
        ...(hc && { OVIS_FAP_NATIVE: "1", OVIS_HC_BIN: hc, HC_SESSION: "ovis-test-" + crypto.randomUUID() }),
        HC_SOCKET: join(root, "hc.sock"), HERDR_SOCKET: join(root, "herdr.sock"), FAP_DRIVERS_WORKSPACE: cwd,
        FAKE_ACP: fixture, HARNESS_KIT_RECORD: join(root, "events.ndjson"),
        ...(herdr && { OVIS_HERDR_BIN: herdr }),
      },
    });
    if (await child.exited !== 0) throw new Error("Public FAP host check failed.");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [command = "doctor", ...rest] = process.argv.slice(2);
  const tasks = command === "smoke" && rest.length === 1 && rest[0] === "--tasks";
  if ((rest.length && !tasks) || !["doctor", "install", "update", "smoke"].includes(command)) throw new Error("Usage: bun scripts/fap-drivers.ts [doctor|install|update|smoke [--tasks]]");
  if (command === "smoke") await smoke(tasks);
  else {
    if (command === "install" || command === "update") console.log("Verified and installed", await install(homedir(), process.env, downloadPublic, Bun.version, command === "update"));
    const result = diagnose(homedir(), process.env);
    console.log(JSON.stringify(result));
    if (result.status !== "configured") process.exitCode = 1;
  }
}

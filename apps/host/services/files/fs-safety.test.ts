import { afterEach, describe, expect, it } from "bun:test";
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DetachedHandle, Held, HeldStat } from "../../platform/held-open.ts";
import { listDirectories } from "./directories.ts";
import {
  FileSafetyError,
  openVerifiedAbsolute,
  openVerifiedUnderRoot,
  parseLinuxMountInfo,
  scrubAbsolutePaths,
  type FileSafetyPolicy,
  type StatLike,
} from "./fs-safety.ts";

function fakeHeld(opts: {
  path: string | null;
  stat: HeldStat;
  children?: Record<string, Held | (() => Held)>;
  entries?: Record<string, HeldStat | null>;
  content?: string;
}): Held {
  const bytes = Buffer.from(opts.content ?? "", "utf8");
  return {
    stat: () => opts.stat,
    statEntry: (name) => opts.entries?.[name] ?? null,
    listEntries: () => Object.keys(opts.entries ?? opts.children ?? {}),
    path: () => opts.path,
    isAt: () => true,
    open: (name) => {
      const child = opts.children?.[name];
      if (child === undefined) {
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      }
      return typeof child === "function" ? child() : child;
    },
    read: (buffer, offset, length, position) => {
      const slice = bytes.subarray(position, position + length);
      slice.copy(buffer, offset);
      return slice.byteLength;
    },
    detachHandle: (): DetachedHandle => ({ kind: "fd", fd: -1 }),
    close: () => {},
  };
}

function expectSafetyError(fn: () => unknown, expectedCode?: string): FileSafetyError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(FileSafetyError);
  const err = caught as FileSafetyError;
  if (expectedCode !== undefined) expect(err.code).toBe(expectedCode);
  // Case 11: error answers never carry an absolute path.
  expect(err.message).not.toMatch(/(?:^|[\s"':(])\/(?:tmp|private|home|Users|var|etc|run)\//);
  expect(err.message).not.toMatch(/[A-Za-z]:\\/);
  return err;
}

describe("fs-safety (#6520 all 11 alias & TOCTOU cases)", () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const makeLayout = () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-fs-safety-"));
    temps.push(root);
    const homeDir = join(root, "home");
    const stateDir = join(root, "state");
    const workspace = join(root, "workspace");
    const outside = join(root, "outside");
    for (const sub of [".ssh", ".aws", ".gnupg", ".claude", ".codex"]) {
      mkdirSync(join(homeDir, sub, "nested"), { recursive: true });
      writeFileSync(join(homeDir, sub, "secret.txt"), `SECRET-${sub}`);
      writeFileSync(join(homeDir, sub, "nested", "deep.txt"), `DEEP-${sub}`);
    }
    mkdirSync(join(stateDir, "sub"), { recursive: true });
    writeFileSync(join(stateDir, "devices.json"), "{}");
    writeFileSync(join(stateDir, "sub", "keys.dat"), "STATE-SUB-SECRET");
    mkdirSync(join(workspace, "sub"), { recursive: true });
    writeFileSync(join(workspace, "ok.txt"), "OK");
    writeFileSync(join(workspace, "sub", "inside.txt"), "INSIDE");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "escape.txt"), "OUTSIDE");
    const policy: FileSafetyPolicy = { stateDir, homeDir, env: { HOME: homeDir, OVIS_STATE_DIR: stateDir } };
    return { root, homeDir, stateDir, workspace, outside, policy };
  };

  it("refuses the sign-ins of other accounts and programs, and no other file of such a name", () => {
    const { homeDir, workspace, policy } = makeLayout();
    for (const path of [".codex-work/auth.json", ".claude-work/.credentials.json", ".omo/agent/auth.json", ".omo/agent/models.json", ".gemini/oauth_creds.json"]) {
      const file = join(homeDir, path);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "SIGN-IN");
      expectSafetyError(() => openVerifiedAbsolute(file, "file", policy), path.startsWith(".omo/agent/m") ? "forbidden_root" : "sensitive_file");
    }
    writeFileSync(join(workspace, "auth.json"), "{}");
    const own = openVerifiedUnderRoot(workspace, ["auth.json"], "file", policy);
    expect(own).not.toBeNull();
    own?.handle.close();
  });

  it.skipIf(process.platform === "win32")("keeps what a link leads to closed, and not the folders beside that", () => {
    const { root, homeDir, policy } = makeLayout(), data = join(root, "data");
    for (const path of ["agent/models.json", "project/README.md"]) { mkdirSync(join(data, path, ".."), { recursive: true }); writeFileSync(join(data, path), "x"); }
    symlinkSync(data, join(homeDir, ".omo"));
    expectSafetyError(() => openVerifiedAbsolute(join(data, "agent/models.json"), "file", policy), "forbidden_root");
    const beside = openVerifiedAbsolute(join(data, "project/README.md"), "file", policy);
    expect(beside).not.toBeNull();
    beside?.handle.close();
  });

  it("1. refuses a symlink swapped in at an intermediate or leaf segment mid-walk", () => {
    const { workspace, outside, policy } = makeLayout();
    const parkedDir = join(workspace, "sub.parked");

    // Intermediate segment swapped to symlink (or NTFS junction on Windows) right before opening it.
    expectSafetyError(
      () =>
        openVerifiedUnderRoot(workspace, ["sub", "inside.txt"], "file", {
          ...policy,
          beforeSegmentOpen: (seg, isLeaf) => {
            if (seg === "sub" && !isLeaf) {
              renameSync(join(workspace, "sub"), parkedDir);
              symlinkSync(outside, join(workspace, "sub"), process.platform === "win32" ? "junction" : "dir");
            }
          },
        }),
      "symlink_refused",
    );
    if (process.platform === "win32") rmSync(join(workspace, "sub"), { recursive: true, force: true });
    else unlinkSync(join(workspace, "sub"));
    renameSync(parkedDir, join(workspace, "sub"));

    // Leaf segment swapped to symlink right before opening it (skip native creation on Windows if unprivileged).
    let supportsNativeFileSymlink = true;
    if (process.platform === "win32") {
      const probe = join(workspace, "sym-probe.txt");
      try {
        symlinkSync(join(outside, "escape.txt"), probe, "file");
        unlinkSync(probe);
      } catch {
        supportsNativeFileSymlink = false;
      }
    }
    if (supportsNativeFileSymlink) {
      expectSafetyError(
        () =>
          openVerifiedUnderRoot(workspace, ["sub", "inside.txt"], "file", {
            ...policy,
            beforeSegmentOpen: (seg, isLeaf) => {
              if (seg === "inside.txt" && isLeaf) {
                unlinkSync(join(workspace, "sub", "inside.txt"));
                symlinkSync(join(outside, "escape.txt"), join(workspace, "sub", "inside.txt"));
              }
            },
          }),
        "symlink_refused",
      );
    }

    // Platform-independent ELOOP refusal check on leaf open (covers Windows without symlink privilege).
    const mockRoot = fakeHeld({
      path: "/work",
      stat: { identity: "8:1", device: "8", mountId: "10", links: 2, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
    });
    const eloopRoot: Held = {
      ...mockRoot,
      open: () => { throw Object.assign(new Error("ELOOP"), { code: "ELOOP" }); },
    };
    expectSafetyError(
      () =>
        openVerifiedUnderRoot("/work", ["swapped.txt"], "file", {
          platform: "linux",
          stateDir: "/home/u/.config/ovis",
          homeDir: "/home/u",
          env: { HOME: "/home/u", OVIS_STATE_DIR: "/home/u/.config/ovis" },
          readMountInfo: () => "10 1 8:1 / / rw - ext4 /dev/sda1 rw\n",
          openDirectory: () => eloopRoot,
          lstat: (p) => (p === "/work" ? { isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false, dev: 8n, ino: 1n } : undefined),
          realpath: (p) => p,
          readdir: () => [],
        }),
      "symlink_refused",
    );
  });

  it("2. refuses hardlinks (nlink > 1) to any protected file and enforces state-file identity guard", () => {
    const { homeDir, stateDir, workspace, policy } = makeLayout();
    const targets = [
      join(stateDir, "sub", "keys.dat"),
      join(homeDir, ".ssh", "secret.txt"),
      join(homeDir, ".aws", "secret.txt"),
      join(homeDir, ".gnupg", "secret.txt"),
      join(homeDir, ".claude", "secret.txt"),
      join(homeDir, ".codex", "secret.txt"),
    ];
    for (let i = 0; i < targets.length; i += 1) {
      const name = `hard-${i}.txt`;
      linkSync(targets[i]!, join(workspace, name));
      expectSafetyError(() => openVerifiedUnderRoot(workspace, [name], "file", policy), "hardlink_refused");
      expectSafetyError(() => openVerifiedAbsolute(join(workspace, name), "file", policy), "hardlink_refused");
    }

    // Fail closed if state directory exceeds verification entry limit.
    expectSafetyError(
      () => openVerifiedUnderRoot(workspace, ["ok.txt"], "file", { ...policy, stateWalkMaxEntries: 0 }),
      "state_guard_unavailable",
    );
  });

  it("3. refuses a leaf or intermediate segment on a different device or mount, and fails closed when mountId is missing", () => {
    const mountInfo = "10 1 8:1 / / rw - ext4 /dev/sda1 rw\n";
    const basePolicy: FileSafetyPolicy = {
      platform: "linux",
      stateDir: "/home/u/.config/ovis",
      homeDir: "/home/u",
      env: { HOME: "/home/u", OVIS_STATE_DIR: "/home/u/.config/ovis" },
      readMountInfo: () => mountInfo,
      lstat: (p) => {
        if (p === "/work") return { isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false, dev: 8n, ino: 100n };
        return undefined;
      },
      realpath: (p) => p,
      readdir: () => [],
    };

    const makeRootHeld = (leafStat: HeldStat, subStat?: HeldStat) => {
      const leaf = fakeHeld({ path: "/work/sub/file.txt", stat: leafStat, content: "DATA" });
      const sub = fakeHeld({
        path: "/work/sub",
        stat: subStat ?? { identity: "8:200", device: "8", mountId: "10", links: 2, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
        children: { "file.txt": leaf },
      });
      return fakeHeld({
        path: "/work",
        stat: { identity: "8:100", device: "8", mountId: "10", links: 2, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
        children: { sub },
      });
    };

    // Different device at leaf
    expectSafetyError(
      () =>
        openVerifiedUnderRoot("/work", ["sub", "file.txt"], "file", {
          ...basePolicy,
          openDirectory: () =>
            makeRootHeld({ identity: "99:1", device: "99", mountId: "10", links: 1, file: true, directory: false, size: 4, mtimeMs: 0, mtimeNs: 0n }),
        }),
      "cross_device_refused",
    );

    // Different device at intermediate segment
    expectSafetyError(
      () =>
        openVerifiedUnderRoot("/work", ["sub", "file.txt"], "file", {
          ...basePolicy,
          openDirectory: () =>
            makeRootHeld(
              { identity: "8:300", device: "8", mountId: "10", links: 1, file: true, directory: false, size: 4, mtimeMs: 0, mtimeNs: 0n },
              { identity: "99:200", device: "99", mountId: "10", links: 2, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
            ),
        }),
      "cross_device_refused",
    );

    // Missing mountId (unverifiable) fails closed
    expectSafetyError(
      () =>
        openVerifiedUnderRoot("/work", ["sub", "file.txt"], "file", {
          ...basePolicy,
          openDirectory: () =>
            makeRootHeld({ identity: "8:300", device: "8", mountId: null, links: 1, file: true, directory: false, size: 4, mtimeMs: 0, mtimeNs: 0n }),
        }),
      "cross_mount_refused",
    );

    // Unsupported platform fails closed with 501
    const unsupported = expectSafetyError(
      () => openVerifiedUnderRoot("/work", ["sub", "file.txt"], "file", { ...basePolicy, platform: "freebsd" }),
      "unsupported_platform",
    );
    expect(unsupported.status).toBe(501);
  });

  it("4. refuses a protected subfolder bind-mounted inside a workspace or as the workspace root (same filesystem)", () => {
    // 4a: Protected subfolder bind-mounted at /work/sub (same device 8:1, different mnt_id 25 vs 10).
    const mountInfo = [
      "10 1 8:1 / / rw - ext4 /dev/sda1 rw",
      "25 10 8:1 /home/u/.ssh /work/sub rw - ext4 /dev/sda1 rw",
    ].join("\n");
    const basePolicy: FileSafetyPolicy = {
      platform: "linux",
      stateDir: "/home/u/.config/ovis",
      homeDir: "/home/u",
      env: { HOME: "/home/u", OVIS_STATE_DIR: "/home/u/.config/ovis" },
      readMountInfo: () => mountInfo,
      lstat: (p) =>
        p === "/work" || p === "/bind-root"
          ? { isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false, dev: 8n, ino: 100n }
          : undefined,
      realpath: (p) => p,
      readdir: () => [],
    };

    const leaf = fakeHeld({
      path: "/work/sub/id_rsa",
      stat: { identity: "8:500", device: "8", mountId: "25", links: 1, file: true, directory: false, size: 4, mtimeMs: 0, mtimeNs: 0n },
    });
    const sub = fakeHeld({
      path: "/work/sub",
      stat: { identity: "8:400", device: "8", mountId: "25", links: 2, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
      children: { id_rsa: leaf },
    });
    const rootHeld = fakeHeld({
      path: "/work",
      stat: { identity: "8:100", device: "8", mountId: "10", links: 2, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
      children: { sub },
    });

    expectSafetyError(
      () => openVerifiedUnderRoot("/work", ["sub", "id_rsa"], "file", { ...basePolicy, openDirectory: () => rootHeld }),
      "cross_mount_refused",
    );

    // 4b: Protected subfolder bind-mounted directly AT the workspace root (/bind-root -> /home/u/.ssh).
    const mountInfoRootBind = [
      "10 1 8:1 / / rw - ext4 /dev/sda1 rw",
      "26 10 8:1 /home/u/.ssh /bind-root rw - ext4 /dev/sda1 rw",
    ].join("\n");
    const bindRootHeld = fakeHeld({
      path: "/bind-root",
      stat: { identity: "8:400", device: "8", mountId: "26", links: 2, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
      children: { id_rsa: leaf },
    });
    expectSafetyError(
      () =>
        openVerifiedUnderRoot("/bind-root", ["id_rsa"], "file", {
          ...basePolicy,
          readMountInfo: () => mountInfoRootBind,
          openDirectory: () => bindRootHeld,
        }),
      "bind_mount_refused",
    );
  });

  it("5. refuses a separate filesystem mounted under a protected folder and also bind-mounted at a workspace (mount root '/')", () => {
    // Round 3 BLOCKER from #6505: separate filesystem 0:99 mounted at /home/u/.ssh (mountRoot "/")
    // AND bind-mounted at /work (mountRoot "/").
    const mountInfo = [
      "10 1 8:1 / / rw - ext4 /dev/sda1 rw",
      "50 10 0:99 / /home/u/.ssh rw - tmpfs tmpfs rw",
      "51 10 0:99 / /work rw - tmpfs tmpfs rw",
    ].join("\n");
    expect(parseLinuxMountInfo(mountInfo)).toHaveLength(3);

    const leaf = fakeHeld({
      path: "/work/id_rsa",
      stat: { identity: "99:2", device: "99", mountId: "51", links: 1, file: true, directory: false, size: 4, mtimeMs: 0, mtimeNs: 0n },
      content: "SSH-KEY",
    });
    const workHeld = fakeHeld({
      path: "/work",
      stat: { identity: "99:1", device: "99", mountId: "51", links: 2, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
      children: { id_rsa: leaf },
    });

    const policy: FileSafetyPolicy = {
      platform: "linux",
      stateDir: "/home/u/.config/ovis",
      homeDir: "/home/u",
      env: { HOME: "/home/u", OVIS_STATE_DIR: "/home/u/.config/ovis" },
      readMountInfo: () => mountInfo,
      openDirectory: () => workHeld,
      lstat: (p) =>
        p === "/work"
          ? { isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false, dev: 99n, ino: 1n }
          : undefined,
      realpath: (p) => p,
      readdir: () => [],
    };

    expectSafetyError(() => openVerifiedUnderRoot("/work", ["id_rsa"], "file", policy), "bind_mount_refused");

    // Also verify when mountinfo cannot be read at all -> fail closed!
    expectSafetyError(
      () =>
        openVerifiedUnderRoot("/work", ["id_rsa"], "file", {
          ...policy,
          readMountInfo: () => { throw new Error("EACCES"); },
        }),
      "mount_unverifiable",
    );
  });

  it("6. refuses a workspace root that is itself a protected folder, its ancestor, or inside it", () => {
    const { root, homeDir, stateDir, policy } = makeLayout();

    // Protected folders themselves
    for (const protectedRoot of [
      stateDir,
      join(stateDir, "sub"),
      join(homeDir, ".ssh"),
      join(homeDir, ".ssh", "nested"),
      join(homeDir, ".aws"),
      join(homeDir, ".gnupg"),
      join(homeDir, ".claude"),
      join(homeDir, ".codex"),
    ]) {
      expectSafetyError(() => openVerifiedUnderRoot(protectedRoot, ["secret.txt"], "file", policy), "forbidden_root");
    }

    // Ancestors of protected folders: homeDir (ancestor of ~/.ssh etc.) and root (ancestor of stateDir)
    expectSafetyError(() => openVerifiedUnderRoot(homeDir, [".ssh", "secret.txt"], "file", policy), "forbidden_root");
    expectSafetyError(() => openVerifiedUnderRoot(root, ["workspace", "ok.txt"], "file", policy), "forbidden_root");

    // Unscoped directory listing allows listing homeDir (~) for the folder picker, while still
    // refusing protected folders themselves and subfolders.
    const listedHome = listDirectories(homeDir, false, false, undefined, policy);
    expect(listedHome).not.toBeNull();
    expectSafetyError(() => listDirectories(join(homeDir, ".ssh"), false, false, undefined, policy), "forbidden_root");
    expectSafetyError(() => listDirectories(stateDir, false, false, undefined, policy), "forbidden_root");
  });

  it("7. Windows: refuses an NTFS junction to a protected folder, including when resolving it fails", () => {
    // 7a: Windows junction at C:\Users\dev\.ssh -> D:\real-ssh; even when realpathSync throws EUNKNOWN
    // (as Bun does on live Windows junctions), readlink resolves it and blocks D:\real-ssh\sub!
    const winPolicyBase: FileSafetyPolicy = {
      platform: "win32",
      stateDir: "C:\\Users\\dev\\.config\\ovis",
      homeDir: "C:\\Users\\dev",
      env: { USERPROFILE: "C:\\Users\\dev", OVIS_STATE_DIR: "C:\\Users\\dev\\.config\\ovis" },
      realpath: () => { throw Object.assign(new Error("EUNKNOWN"), { code: "EUNKNOWN" }); },
      readdir: () => [],
    };

    const dirStat: StatLike = { isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false, dev: 1n, ino: 1n };
    const linkStat: StatLike = { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false, dev: 1n, ino: 2n };

    const winLstat = (p: string): StatLike | undefined => {
      const lower = p.toLowerCase();
      if (lower === "c:\\users\\dev\\.ssh") return linkStat;
      if (
        lower === "c:\\" ||
        lower === "c:\\users" ||
        lower === "c:\\users\\dev" ||
        lower === "d:\\" ||
        lower === "d:\\real-ssh" ||
        lower === "d:\\real-ssh\\sub"
      ) {
        return dirStat;
      }
      return undefined;
    };

    const dummyHeld = (p: string, id: string) =>
      fakeHeld({
        path: p,
        stat: { identity: id, device: "1", mountId: "1:d:\\", links: 1, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
        children: {
          "key.txt": fakeHeld({
            path: `${p}\\key.txt`,
            stat: { identity: `${id}-f`, device: "1", mountId: "1:d:\\", links: 1, file: true, directory: false, size: 5, mtimeMs: 0, mtimeNs: 0n },
          }),
        },
      });

    // Attempting to register D:\real-ssh\sub (subfolder of the junction target of ~/.ssh) is refused!
    expectSafetyError(
      () =>
        openVerifiedUnderRoot("D:\\real-ssh\\sub", ["key.txt"], "file", {
          ...winPolicyBase,
          lstat: winLstat,
          readlink: (p) => {
            if (p.toLowerCase() === "c:\\users\\dev\\.ssh") return "\\??\\D:\\real-ssh";
            throw Object.assign(new Error("EINVAL"), { code: "EINVAL" });
          },
          openDirectory: (p) => dummyHeld(p, p.toLowerCase().includes("real-ssh") ? "1:500" : "1:900"),
        }),
      "forbidden_root",
    );

    // 7b: When resolving the Windows junction FAILS (readlink throws), fail closed!
    expectSafetyError(
      () =>
        openVerifiedUnderRoot("D:\\work", ["ok.txt"], "file", {
          ...winPolicyBase,
          lstat: winLstat,
          readlink: () => { throw Object.assign(new Error("EUNKNOWN"), { code: "EUNKNOWN" }); },
          openDirectory: (p) => dummyHeld(p, "1:900"),
        }),
      "protected_path_unverifiable",
    );
  });

  it("8. Windows: refuses 8.3 short-name aliases of blocked names via the opened handle's final path, and fails closed if path() is null", () => {
    const dirStat: StatLike = { isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false, dev: 1n, ino: 1n };
    const winPolicy: FileSafetyPolicy = {
      platform: "win32",
      stateDir: "C:\\Users\\dev\\.config\\ovis",
      homeDir: "C:\\Users\\dev",
      env: { USERPROFILE: "C:\\Users\\dev", OVIS_STATE_DIR: "C:\\Users\\dev\\.config\\ovis" },
      lstat: (p) => (p.toLowerCase().startsWith("c:\\work") || p.toLowerCase() === "c:\\" ? dirStat : undefined),
      realpath: (p) => p,
      readdir: () => [],
    };

    for (const [shortName, canonicalFinalPath] of [
      ["DEVICE~1.JSO", "C:\\work\\devices.json"],
      ["ENV~1", "C:\\work\\.env.production"],
      ["SECRET~1.KEY", "C:\\work\\server.key"],
    ] as const) {
      const leaf = fakeHeld({
        path: canonicalFinalPath,
        stat: { identity: "1:20", device: "1", mountId: "1:c:\\", links: 1, file: true, directory: false, size: 10, mtimeMs: 0, mtimeNs: 0n },
      });
      const rootHeld = fakeHeld({
        path: "C:\\work",
        stat: { identity: "1:10", device: "1", mountId: "1:c:\\", links: 1, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
        children: { [shortName]: leaf },
      });
      expectSafetyError(
        () => openVerifiedUnderRoot("C:\\work", [shortName], "file", { ...winPolicy, openDirectory: () => rootHeld }),
        "sensitive_file",
      );
    }

    // If GetFinalPathNameByHandleW returns null, fail closed!
    const nullPathLeaf = fakeHeld({
      path: null,
      stat: { identity: "1:21", device: "1", mountId: "1:c:\\", links: 1, file: true, directory: false, size: 10, mtimeMs: 0, mtimeNs: 0n },
    });
    const rootHeld = fakeHeld({
      path: "C:\\work",
      stat: { identity: "1:10", device: "1", mountId: "1:c:\\", links: 1, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
      children: { "PLAIN.TXT": nullPathLeaf },
    });
    expectSafetyError(
      () => openVerifiedUnderRoot("C:\\work", ["PLAIN.TXT"], "file", { ...winPolicy, openDirectory: () => rootHeld }),
      "path_unverifiable",
    );
  });

  it("9. refuses config directly under a workspace folder that is itself .git", () => {
    const { root, policy } = makeLayout();
    const dotGit = join(root, "repo", ".git");
    mkdirSync(dotGit, { recursive: true });
    writeFileSync(join(dotGit, "config"), "[core]\n\tbare = false\n");
    writeFileSync(join(dotGit, "HEAD"), "ref: refs/heads/main\n");

    expectSafetyError(() => openVerifiedUnderRoot(dotGit, ["config"], "file", policy), "sensitive_file");
    expectSafetyError(() => openVerifiedAbsolute(join(dotGit, "config"), "file", policy), "sensitive_file");

    // Non-sensitive file in .git (like HEAD) still verifies cleanly
    const head = openVerifiedUnderRoot(dotGit, ["HEAD"], "file", policy);
    expect(head).not.toBeNull();
    head?.handle.close();
  });

  it.skipIf(process.platform === "win32")("10. refuses a FIFO leaf without blocking and returns null for directories", () => {
    const { workspace, policy } = makeLayout();
    const fifo = join(workspace, "events.fifo");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);

    const started = performance.now();
    expectSafetyError(() => openVerifiedUnderRoot(workspace, ["events.fifo"], "file", policy), "not_regular_file");
    expectSafetyError(() => openVerifiedAbsolute(fifo, "file", policy), "not_regular_file");
    expect(performance.now() - started).toBeLessThan(1_000);

    // Directories return null on file opens (so callers answer 404 not_found)
    expect(openVerifiedUnderRoot(workspace, ["sub"], "file", policy)).toBeNull();
    expect(openVerifiedAbsolute(join(workspace, "sub"), "file", policy)).toBeNull();
  });

  it("11. scrubs POSIX, Windows, UNC, and named-pipe absolute paths (including spaces) from error strings", () => {
    expect(scrubAbsolutePaths("cannot reach herdr at /home/alice/.config/herdr/herdr.sock: ENOENT"))
      .toBe("cannot reach herdr at <path>: ENOENT");
    expect(scrubAbsolutePaths("open '/home/Alice Smith/private/key' failed"))
      .toBe("open '<path>' failed");
    expect(scrubAbsolutePaths("cannot reach herdr at /home/Alice Smith/private/herdr.sock: ENOENT"))
      .toBe("cannot reach herdr at <path>: ENOENT");
    expect(scrubAbsolutePaths("open failed: C:\\Users\\alice\\AppData\\Roaming\\herdr\\herdr.sock"))
      .toBe("open failed: <path>");
    expect(scrubAbsolutePaths("open failed: C:\\Users\\Alice Smith\\Documents\\secret.txt"))
      .toBe("open failed: <path>");
    expect(scrubAbsolutePaths("pipe error \\\\.\\pipe\\C:\\Users\\alice\\herdr.sock"))
      .toBe("pipe error <path>");
    expect(scrubAbsolutePaths("share failed \\\\fileserver\\secret\\key.pem"))
      .toBe("share failed <path>");
  });

  it("allows an ordinary '..notes.txt' file directly under a Linux mount point and pins swapped roots", () => {
    const mountInfo = "10 1 8:1 / / rw - ext4 /dev/sda1 rw\n20 10 8:2 / /work rw - ext4 /dev/sda2 rw\n";
    const basePolicy: FileSafetyPolicy = {
      platform: "linux",
      stateDir: "/home/u/.config/ovis",
      homeDir: "/home/u",
      env: { HOME: "/home/u", OVIS_STATE_DIR: "/home/u/.config/ovis" },
      readMountInfo: () => mountInfo,
      lstat: (p) => (p === "/work" ? { isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false, dev: 8n, ino: 1n } : undefined),
      realpath: (p) => p,
      readdir: () => [],
    };
    const dotDotLeaf = fakeHeld({
      path: "/work/..notes.txt",
      stat: { identity: "8:2", device: "8", mountId: "20", links: 1, file: true, directory: false, size: 4, mtimeMs: 0, mtimeNs: 0n },
    });
    const workRoot = fakeHeld({
      path: "/work",
      stat: { identity: "8:1", device: "8", mountId: "20", links: 2, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
      children: { "..notes.txt": dotDotLeaf },
    });
    const ok = openVerifiedUnderRoot("/work", ["..notes.txt"], "file", { ...basePolicy, openDirectory: () => workRoot });
    expect(ok).not.toBeNull();
    ok?.handle.close();

    // If the opened root handle reports a different path than canonicalTarget (swapped ancestor), refuse.
    const movedRoot = fakeHeld({
      path: "/somewhere-else",
      stat: { identity: "8:9", device: "8", mountId: "10", links: 2, file: false, directory: true, size: 0, mtimeMs: 0, mtimeNs: 0n },
    });
    expectSafetyError(
      () => openVerifiedUnderRoot("/work", ["..notes.txt"], "file", { ...basePolicy, openDirectory: () => movedRoot }),
      "forbidden_root",
    );
  });
});

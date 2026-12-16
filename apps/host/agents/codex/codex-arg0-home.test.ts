import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as nodeFs from "node:fs";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { arg0LockedHome } from "./codex-home.ts";

describe.skipIf(process.platform !== "linux")("local 15: a Codex process's home by its arg0 lock", () => {
  let root: string;
  let home: string;
  let other: string;
  let holders: ReturnType<typeof Bun.spawn>[];
  const folder = (base: string) => join(base, "tmp", "arg0-linux");
  const arg0 = (base: string, name = "codex-arg0abc") => {
    mkdirSync(join(folder(base), name), { recursive: true });
    return join(folder(base), name, ".lock");
  };
  const holding = async (...locks: string[]) => {
    const holder = Bun.spawn(
      ["python3", "-c", "import sys,fcntl\nfiles=[open(f,'a') for f in sys.argv[1:]]\nfor f in files: fcntl.flock(f,fcntl.LOCK_EX)\nprint('ready',flush=True)\nsys.stdin.read()", ...locks],
      { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
    );
    holders.push(holder);
    expect((await holder.stdout.getReader().read()).done).toBe(false);
    return holder.pid;
  };

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-arg0-")));
    home = join(root, "home");
    other = join(root, "other");
    mkdirSync(home);
    mkdirSync(other);
    holders = [];
  });

  afterEach(async () => {
    for (const holder of holders) {
      holder.kill();
      await holder.exited;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("tells the home whose own folder holds the lock, and no home linked into that folder", async () => {
    const pid = await holding(arg0(home));
    expect(arg0LockedHome(pid, [home])).toBe(home);
    expect(arg0LockedHome(process.pid, [home])).toBeNull();
    // a home whose tmp, or whose arg0-linux, is a link into that home's: alone it is not told, beside the home only the home is
    const viaTmp = join(root, "via-tmp");
    mkdirSync(viaTmp);
    symlinkSync(join(home, "tmp"), join(viaTmp, "tmp"));
    const viaFolder = join(root, "via-folder");
    mkdirSync(join(viaFolder, "tmp"), { recursive: true });
    symlinkSync(folder(home), folder(viaFolder));
    for (const linked of [viaTmp, viaFolder]) {
      expect(arg0LockedHome(pid, [linked])).toBeNull();
      expect(arg0LockedHome(pid, [linked, home])).toBe(home);
    }
    // the home itself named through a link is the same home, told as first given
    const alias = join(root, "alias");
    symlinkSync(home, alias);
    expect(arg0LockedHome(pid, [alias, home])).toBe(alias);
  });

  it("tells nothing by a process folder or lock file that is a link, a lock with a second link, or locks in two homes", async () => {
    const real = arg0(other, "codex-arg0real");
    mkdirSync(folder(home), { recursive: true });
    symlinkSync(join(folder(other), "codex-arg0real"), join(folder(home), "codex-arg0link"));
    mkdirSync(join(folder(home), "codex-arg0file"));
    symlinkSync(real, join(folder(home), "codex-arg0file", ".lock"));
    const pid = await holding(real);
    expect(arg0LockedHome(pid, [home])).toBeNull();
    expect(arg0LockedHome(pid, [home, other])).toBe(other);

    const twice = arg0(home, "codex-arg0twice");
    writeFileSync(twice, "");
    linkSync(twice, join(root, "second"));
    expect(arg0LockedHome(await holding(twice), [home])).toBeNull();

    const both = await holding(arg0(home, "codex-arg0x"), arg0(other, "codex-arg0y"));
    expect(arg0LockedHome(both, [home, other])).toBeNull();
    expect(arg0LockedHome(both, [home])).toBe(home);
  });

  it("tells nothing when the folder becomes a link while it is read, though the lock is still found through it", async () => {
    const pid = await holding(arg0(home));
    const read = nodeFs.readdirSync;
    const swap = spyOn(nodeFs, "readdirSync").mockImplementation(((path: nodeFs.PathLike, ...rest: unknown[]) => {
      const names = (read as (...args: unknown[]) => string[])(path, ...rest);
      if (String(path) === folder(home)) {
        renameSync(folder(home), join(other, "arg0-moved"));
        symlinkSync(join(other, "arg0-moved"), folder(home));
      }
      return names;
    }) as never);
    try {
      expect(arg0LockedHome(pid, [home])).toBeNull();
    } finally {
      swap.mockRestore();
    }
    expect(arg0LockedHome(pid, [home])).toBeNull();
  });
});

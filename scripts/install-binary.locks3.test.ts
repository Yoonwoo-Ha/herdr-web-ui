import { afterEach, describe, expect, it } from "bun:test";

import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cleanDirs, pc, release } from "./install-binary.fixture.ts";

afterEach(cleanDirs);


describe.skipIf(process.platform === "win32")("install.sh binary install stale & live locks", () => {
  it("removes the lock folder a run cut off while it released the lock left, and fails no run whose pid it names", () => {
    const { releases, key, run, ovis } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    mkdirSync(join(ovis, ".install.lock.gone-1"), { recursive: true });
    writeFileSync(join(ovis, ".install.lock.gone-1", "pid"), "1\n");
    const result = run(`mkdir -p "${ovis}/.install.lock.gone-$$/.install.lock" && echo 1 > "${ovis}/.install.lock.gone-$$/.install.lock/pid" && install_binary 1.2.3`);
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain("installed Ovis 1.2.3");
    expect(readdirSync(ovis).filter((name) => name.startsWith(".install.lock"))).toEqual([]);
  });

  it("lets one waiter at a time break a stale lock, with a mkdir that never refuses", async () => {
    const { releases, key, start, standIn, ovis, home } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    standIn("mkdir", `exec "${Bun.which("mkdir")}" -p "$@"`);
    const sync = join(home, "sync");
    mkdirSync(sync);
    const lock = join(ovis, ".install.lock");
    standIn("find", `if [ "$1" = "${lock}" ]; then
  if (set -C; : > "${sync}/breaking") 2>/dev/null; then sleep 0.1; rm -f "${sync}/breaking"; else : > "${sync}/two-breakers"; fi
fi
exec "${Bun.which("find")}" "$@"`);
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "pid"), "");
    utimesSync(lock, new Date(Date.now() - 300_000), new Date(Date.now() - 300_000));
    const barrier = join(home, "barrier");
    const runs = [0, 1, 2, 3, 4, 5].map(() => start(`while [ ! -e "${barrier}" ]; do sleep 0.01; done; install_binary 1.2.3`));
    writeFileSync(barrier, "");
    const results = await Promise.all(runs);
    for (const result of results) expect(result.code, result.out).toBe(0);
    expect(existsSync(join(sync, "two-breakers")), "two waiters broke the lock at once").toBe(false);
  }, 60_000);

  it("leaves a fresh holder's lock to it when a slow breaker judged the lock before it stale", async () => {
    const { releases, key, start, standIn, ovis, home } = pc({ lockWait: 1 });
    release(releases, "1.2.3", key.privateKeyPem);
    standIn("mkdir", `exec "${Bun.which("mkdir")}" -p "$@"`);
    const sync = join(home, "sync");
    mkdirSync(sync);
    const lockPid = join(ovis, ".install.lock", "pid");
    standIn("cat", `if [ "$1" = "${lockPid}" ] && [ ! -e "${sync}/judged" ]; then
  "${Bun.which("cat")}" "$1"; : > "${sync}/judged"
  until [ -e "${sync}/fresh" ]; do sleep 0.01; done; exit 0
fi
exec "${Bun.which("cat")}" "$@"`);
    const dead = Bun.spawn(["sh", "-c", "exit 0"]);
    await dead.exited;
    mkdirSync(join(ovis, ".install.lock"), { recursive: true });
    writeFileSync(lockPid, `${dead.pid}\n`);
    const breaker = start("install_binary 1.2.3");
    const deadline = Date.now() + 20_000;
    while (!existsSync(join(sync, "judged"))) { if (Date.now() > deadline) throw new Error("the breaker never read the holder"); await Bun.sleep(10); }
    writeFileSync(lockPid, `${process.pid}\n`);
    writeFileSync(join(sync, "fresh"), "");
    const result = await breaker;
    expect(result.code, result.out).not.toBe(0);
    expect(result.out).toContain(`(pid ${process.pid})`);
    expect(readFileSync(lockPid, "utf8")).toBe(`${process.pid}\n`);
  }, 60_000);

  it("takes over the lock of an install that died, and waits out a live one's, then says who holds it", () => {
    const { releases, key, run, ovis } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    const lock = join(ovis, ".install.lock");
    const dead = Bun.spawnSync(["sh", "-c", "echo $$"]).stdout.toString().trim();
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "pid"), `${dead}\n`);
    const taken = run("install_binary 1.2.3");
    expect(taken.code, taken.out).toBe(0);
    expect(existsSync(lock)).toBe(false);
    const waiting = pc({ lockWait: 2 });
    release(waiting.releases, "1.2.3", waiting.key.privateKeyPem);
    const holder = Bun.spawn(["sleep", "30"]);
    try {
      mkdirSync(join(waiting.ovis, ".install.lock"), { recursive: true });
      writeFileSync(join(waiting.ovis, ".install.lock", "pid"), `${holder.pid}\n`);
      const refused = waiting.run("install_binary 1.2.3");
      expect(refused.code).not.toBe(0);
      expect(refused.out).toContain(`another install is running in ${waiting.ovis} (pid ${holder.pid})`);
      expect(readFileSync(join(waiting.ovis, ".install.lock", "pid"), "utf8").trim()).toBe(String(holder.pid));
      expect(existsSync(join(waiting.ovis, "bin"))).toBe(false);
    } finally {
      holder.kill();
    }
  });
});

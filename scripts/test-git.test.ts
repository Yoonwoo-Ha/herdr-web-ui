import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

// what a shared VM's agent left in the account: an author, and SSH signing of every commit and tag through a signer that refuses
const home = mkdtempSync(join(tmpdir(), "ovis-hostile-home-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const signer = join(home, "refusing-signer");
writeFileSync(signer, "#!/bin/sh\necho 'agent refused operation' >&2\nexit 1\n", { mode: 0o755 });
writeFileSync(join(home, ".gitconfig"), `[user]\n\tname = account\n\temail = account@example.invalid\n\tsigningkey = ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOvisTestKeyThatNoAgentHolds\n[commit]\n\tgpgsign = true\n[tag]\n\tgpgSign = true\n[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tprogram = ${signer}\n`);

/** A process that starts with that account's environment, as a test or a browser script run on that VM does. */
function asTheAccount(argv: string[]): { exit: number | null; out: string; err: string } {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  // the test herdr session stays the one this run uses: its socket is under the config folder, not under HOME
  const config = process.env["XDG_CONFIG_HOME"] || join(homedir(), ".config");
  const ran = Bun.spawnSync(argv, { cwd: join(import.meta.dir, ".."), env: { ...environment, HOME: home, XDG_CONFIG_HOME: config }, stdout: "pipe", stderr: "pipe" });
  return { exit: ran.exitCode, out: ran.stdout.toString().trim(), err: ran.stderr.toString().trim() };
}

describe("a test's git fixture", () => {
  it("commits through committedRepo, with no env from its caller, where the account signs every commit with a signer that refuses", () => {
    const fixture = `import { rmSync } from "node:fs"; import { committedRepo } from ${JSON.stringify(join(import.meta.dir, "test-git.ts"))};
      const { repo, git } = committedRepo("ovis-signed-"); console.log(git("log", "--format=%an %G?").stdout.toString().trim()); rmSync(repo, { recursive: true, force: true });`;
    expect(asTheAccount([process.execPath, "--no-env-file", "-e", fixture])).toEqual({ exit: 0, out: "ovis test N", err: "" });
  });

  it("keeps the tests' git config where only this process can write, never at a shared path another account made first", () => {
    const shared = mkdtempSync(join(tmpdir(), "ovis-shared-tmp-"));
    try {
      // another account's file at the path every run once shared, with the config's very content, writable by all
      const planted = join(shared, "ovis-test-gitconfig");
      writeFileSync(planted, "[user]\n\tname = ovis test\n\temail = test@example.invalid\n");
      chmodSync(planted, 0o666);
      const probe = `import { statSync } from "node:fs"; import { dirname } from "node:path"; import { testGitEnv } from ${JSON.stringify(join(import.meta.dir, "test-git.ts"))};
        const config = testGitEnv()["GIT_CONFIG_GLOBAL"]; const folder = statSync(dirname(config)), file = statSync(config);
        console.log(JSON.stringify({ config, folder: (folder.mode & 0o777).toString(8), file: (file.mode & 0o777).toString(8), owned: folder.uid === process.getuid() && file.uid === process.getuid() }));`;
      const ran = Bun.spawnSync([process.execPath, "--no-env-file", "-e", probe], { env: { ...process.env, TMPDIR: shared }, stdout: "pipe", stderr: "pipe" });
      expect(ran.stderr.toString()).toBe("");
      const seen = JSON.parse(ran.stdout.toString()) as { config: string; folder: string; file: string; owned: boolean };
      expect({ planted: seen.config === planted, folder: seen.folder, file: seen.file, owned: seen.owned }).toEqual({ planted: false, folder: "700", file: "600", owned: true });
    } finally {
      rmSync(shared, { recursive: true, force: true });
    }
  });

  it("tags in the repository diff's fixture where the account signs every tag with a signer that refuses", () => {
    const ran = asTheAccount([process.execPath, "--no-env-file", "test", "./apps/host/services/files/repo-diff.test.ts", "-t", "comparing two commits"]);
    expect({ exit: ran.exit, failed: ran.err.split("\n").filter((line) => /^error:|\(fail\)/.test(line)) }).toEqual({ exit: 0, failed: [] });
  }, 60_000);
});

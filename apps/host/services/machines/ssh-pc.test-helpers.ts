import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";

const SSHD = ["/usr/sbin/sshd", "/usr/local/sbin/sshd"].find((path) => existsSync(path));
/** A PC that has no sshd, or is Windows, cannot be reached over SSH by its own tests. */
export const HAS_SSHD = SSHD !== undefined && process.platform !== "win32";

export interface SshBox {
  /** as somebody types it */ readonly destination: string;
  /** the home folder of whoever signs in there */ readonly home: string;
  /** the `ssh` that this server is to run (OVIS_SSH): the system's own, with a config of the test's instead of the person's */ readonly ssh: string;
  /** A command that is found there first. */
  command(name: string, script: string): void;
  /** Takes the only key that may sign in away, or gives it back. */
  lets(isIn: boolean): void;
  /** Forgets the host key of that PC here, or knows another one for it. */
  knows(key: "none" | "another" | "its own"): void;
  /** Ends every connection and answers no other until `start`. */
  stop(): Promise<void>;
  start(): Promise<void>;
  close(): Promise<void>;
}

const run = (...command: string[]): void => {
  const { exitCode, stderr } = Bun.spawnSync(command, { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  if (exitCode !== 0) throw new Error(`${command[0]}: ${stderr.toString()}`);
};
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** An sshd of the test's own on this PC, whose sessions have a home folder of their own: nothing of the person's is read or changed. `more` goes into its config. */
export async function sshBox(more = ""): Promise<SshBox> {
  const dir = mkdtempSync("/tmp/ovis-ssh-box-"), at = (name: string): string => join(dir, name), port = await freePort(), user = userInfo().username;
  const home = at("home"), bin = join(home, ".local/bin");
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  for (const name of ["host", "other", "id"]) run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", at(name));
  const publicKey = readFileSync(at("id.pub"), "utf8");
  // sshd takes the first value of an option
  writeFileSync(at("sshd_config"), `${more}\nPort ${port}\nListenAddress 127.0.0.1\nHostKey ${at("host")}\nAuthorizedKeysFile ${at("authorized")}\nPidFile none\nUsePAM no\nStrictModes no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nSetEnv HOME=${home}\n`);
  writeFileSync(at("ssh_config"), `Host *\n  HostKeyAlias [127.0.0.1]:${port}\n  IdentityFile ${at("id")}\n  IdentitiesOnly yes\n  IdentityAgent none\n  UserKnownHostsFile ${at("known")}\n  GlobalKnownHostsFile none\n`);
  writeFileSync(at("ssh"), `#!/bin/sh\nexec ssh -F ${at("ssh_config")} "$@"\n`, { mode: 0o755 });
  let sshd: Bun.Subprocess | undefined;
  const box: SshBox = {
    destination: `${user}@127.0.0.1:${port}`, home, ssh: at("ssh"),
    command(name, script) { writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 }); },
    lets(isIn) { writeFileSync(at("authorized"), isIn ? publicKey : ""); },
    knows(key) { writeFileSync(at("known"), key === "none" ? "" : `[127.0.0.1]:${port} ${readFileSync(at(key === "another" ? "other.pub" : "host.pub"), "utf8")}`); },
    async stop() {
      const ends = sshd;
      sshd = undefined;
      // each session is a process of its own, which outlives the one that listens
      if (ends) Bun.spawnSync(["pkill", "-P", String(ends.pid)]);
      ends?.kill();
      await ends?.exited;
    },
    async start() {
      sshd = Bun.spawn([SSHD!, "-D", "-e", "-f", at("sshd_config")], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      for (const until = performance.now() + 5_000; performance.now() < until; await Bun.sleep(20)) {
        const isUp = await Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } }).then((socket) => { socket.end(); return true; }, () => false);
        if (isUp) return;
      }
      throw new Error("The test's sshd did not start");
    },
    async close() { await box.stop(); rmSync(dir, { recursive: true, force: true }); },
  };
  // the real ones of this PC would tell of its own Ovis
  for (const name of ["herdr", "systemctl"]) box.command(name, "exit 1");
  box.lets(true);
  box.knows("its own");
  await box.start();
  return box;
}

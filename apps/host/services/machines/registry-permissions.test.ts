import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { shellQuote } from "../access/machine-security.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { homeUnsafe, registryUnsafe, toolMissing } from "./machine-setup.ts";
import { BUNDLE_DIR, detectHost, LINUX_MOUNT_TYPE, MACOS_ACL, posixHost, windowsHost } from "./remote-host.ts";
import { SshConnection } from "./ssh.ts";

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) {
    try { chmodSync(join(home, ".ovis"), 0o700); } catch {}
    // a macOS case puts deny entries on its home, as macOS does on real ones: they go before the folder can
    if (process.platform === "darwin") await Bun.$`chmod -R -N ${home}`.nothrow().quiet();
    rmSync(home, { recursive: true, force: true });
  }
});

const registration: BridgeDescriptor = { managed_remote: true, port: 31020, token: "a".repeat(64), pid: 4242, socket_path: "/home/u/.config/herdr/herdr.sock", bridge_protocol: 1, bundle_version: "61" };

/** a PC's home with one bridge registration, as a bridge writes it: the home 0700, ~/.ovis and its bridges folder 0700, the file 0600 */
function pc() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-registry-")));
  homes.push(home);
  chmodSync(home, 0o700);
  const ovis = join(home, ".ovis"), bridges = join(ovis, "bridges");
  mkdirSync(bridges, { recursive: true, mode: 0o700 });
  chmodSync(ovis, 0o700);
  chmodSync(bridges, 0o700);
  const file = join(bridges, "a1.json");
  writeFileSync(file, JSON.stringify(registration), { mode: 0o600 });
  return { home, ovis, bridges, file };
}

/** the PC's sh over SSH, as posixHost reads the registrations there; the commands `shims` holds first, where given */
const ssh = (home: string, shims?: string) => ({
  run: async (script: string) => Bun.$`sh -c ${script}`.env({ ...process.env, HOME: home, ...(shims ? { PATH: `${shims}:${process.env["PATH"]}` } : {}) }).nothrow().text(),
}) as unknown as SshConnection;
const read = (home: string, shims?: string) => posixHost.descriptors(ssh(home, shims)).then((found) => found, (error: Error) => error.message);

/** a folder of commands that stand in for the PC's own, each given as its shell script */
function shims(home: string, commands: Record<string, string>): string {
  const dir = join(home, "shims");
  mkdirSync(dir, { recursive: true });
  for (const [name, script] of Object.entries(commands)) writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return dir;
}
/** `stat` that answers `answer` for the open registration (Linux names it /dev/fd/3, macOS reads it from stdin) and stats everything else for real */
const fdStat = (answer: string) => `last=; for a in "$@"; do last=$a; done; case "$last" in /dev/fd/3|%*) echo "${answer}"; exit 0;; esac; exec /usr/bin/stat "$@"`;

describe.skipIf(process.platform === "win32")("reading a PC's bridge registrations from ~/.ovis/bridges under one strict rule", () => {
  it("reads a registration whose home, folders and file are the account's own and writable by it alone", async () => {
    const { home } = pc();
    expect(await read(home)).toEqual([registration]);
  });

  it("refuses, naming the path, a registration file or folder another account could write", async () => {
    const group = pc();
    chmodSync(group.file, 0o620);
    expect(await read(group.home)).toBe(registryUnsafe(group.file));
    const world = pc();
    chmodSync(world.bridges, 0o707);
    expect(await read(world.home)).toBe(registryUnsafe(world.bridges));
    const ovis = pc();
    chmodSync(ovis.ovis, 0o770);
    expect(await read(ovis.home)).toBe(registryUnsafe(ovis.ovis));
  });

  it("refuses a home folder another account could change, with the advice to fix it", async () => {
    const shared = pc();
    chmodSync(shared.home, 0o770);
    expect(await read(shared.home)).toBe(homeUnsafe(shared.home));
  });

  it.skipIf(process.getuid?.() === 0)("refuses a home folder that is not the account's own", async () => {
    const { home } = pc();
    // the SSH account as another uid sees it: the home is neither its own nor root's
    expect(await read(home, shims(home, { id: `if [ "$1" = "-u" ]; then echo 4242; else exec /usr/bin/id "$@"; fi` }))).toBe(homeUnsafe(home));
  });

  it("refuses a link anywhere below the home folder: the registration, the bridges folder, ~/.ovis", async () => {
    const file = pc();
    writeFileSync(join(file.home, "elsewhere.json"), JSON.stringify(registration), { mode: 0o600 });
    rmSync(file.file);
    symlinkSync(join(file.home, "elsewhere.json"), file.file);
    expect(await read(file.home)).toBe(registryUnsafe(file.file));
    const bridges = pc();
    mkdirSync(join(bridges.home, "moved"), { mode: 0o700 });
    rmSync(bridges.bridges, { recursive: true });
    symlinkSync(join(bridges.home, "moved"), bridges.bridges);
    expect(await read(bridges.home)).toBe(registryUnsafe(bridges.bridges));
    const ovis = pc();
    rmSync(ovis.ovis, { recursive: true });
    mkdirSync(join(ovis.home, "ovis-moved", "bridges"), { recursive: true, mode: 0o700 });
    symlinkSync(join(ovis.home, "ovis-moved"), ovis.ovis);
    expect(await read(ovis.home)).toBe(registryUnsafe(ovis.ovis));
  });

  it("refuses a home folder that is itself a link, naming it", async () => {
    const { home } = pc();
    const link = `${home}-link`;
    symlinkSync(home, link);
    homes.push(link);
    expect(await read(link)).toBe(registryUnsafe(link));
  });

  it.skipIf(process.getuid?.() === 0)("refuses a bridges folder whose listing cannot be read, never taking it for empty", async () => {
    const { home, bridges } = pc();
    chmodSync(bridges, 0o300);
    try { expect(await read(home)).toBe(registryUnsafe(bridges)); } finally { chmodSync(bridges, 0o700); }
  });

  it("refuses a registration too big or not a registration, naming it, so no older one stands in for it", async () => {
    const big = pc();
    writeFileSync(big.file, "x".repeat(16 * 1024 + 1), { mode: 0o600 });
    expect(await read(big.home)).toBe(registryUnsafe(big.file));
    const corrupt = pc();
    writeFileSync(corrupt.file, "{\"port\": 31020, \"tok", { mode: 0o600 });
    expect(await read(corrupt.home)).toBe(registryUnsafe(corrupt.file));
    const empty = pc();
    writeFileSync(empty.file, "", { mode: 0o600 });
    expect(await read(empty.home)).toBe(registryUnsafe(empty.file));
  });

  it("refuses a registration that names no slot (no socket_path), naming it, so it shadows nothing as an empty one", async () => {
    for (const body of ["{}", JSON.stringify({ port: 31030, token: "a".repeat(64) }), JSON.stringify({ socket_path: "" })]) {
      const { home, file } = pc();
      writeFileSync(file, body, { mode: 0o600 });
      expect(await read(home)).toBe(registryUnsafe(file));
    }
  });

  it("reads from the folder older releases used only the files of the sockets it is asked for", async () => {
    const { home } = pc();
    const old = join(home, ".config", "herdr-web-ui", "bridges");
    mkdirSync(old, { recursive: true });
    const name = (socket: string) => `${createHash("sha256").update(socket).digest("hex")}.json`;
    for (const socket of ["/a", "/b"]) writeFileSync(join(old, name(socket)), JSON.stringify({ port: 1, token: "a".repeat(64), socket_path: socket }));
    let said = "";
    const at = { run: async (script: string) => (said = await Bun.$`sh -c ${script}`.env({ ...process.env, HOME: home }).nothrow().text()) } as unknown as SshConnection;
    const found = await posixHost.legacyDescriptors(at, ["/a"]);
    expect(found.map((descriptor) => descriptor.socket_path)).toEqual(["/a"]);
    expect(said.split("\n").filter((line) => line.startsWith("BODY ")).map((line) => line.split(" ")[1])).toEqual([join(old, name("/a"))]);
  });

  it("takes a readable, empty bridges folder for an empty registry", async () => {
    const { home, file } = pc();
    rmSync(file);
    expect(await read(home)).toEqual([]);
  });

  it("takes a ~/.ovis or bridges folder that is confirmed missing for an empty registry", async () => {
    const none = pc();
    rmSync(none.ovis, { recursive: true });
    expect(await read(none.home)).toEqual([]);
    const empty = pc();
    rmSync(empty.bridges, { recursive: true });
    expect(await read(empty.home)).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)("refuses a bridges folder it cannot check, never taking it for missing", async () => {
    const hidden = pc();
    rmSync(hidden.bridges, { recursive: true });
    chmodSync(hidden.ovis, 0o000);
    expect(await read(hidden.home)).toBe(registryUnsafe(hidden.bridges));
  });

  it("refuses a registration whose open file cannot be read as a file, or is not the one its path names", async () => {
    const empty = pc();
    expect(await read(empty.home, shims(empty.home, { stat: fdStat("") }))).toBe(registryUnsafe(empty.file));
    const swapped = pc();
    const uid = (await Bun.$`id -u`.text()).trim();
    expect(await read(swapped.home, shims(swapped.home, { stat: fdStat(`1:1 600 ${uid}`) }))).toBe(registryUnsafe(swapped.file));
  });

  it.skipIf(process.platform !== "linux")("refuses a home folder on an NFSv4 mount, whose ACLs follow no mode bits", async () => {
    const { home } = pc();
    expect(await read(home, shims(home, { awk: "echo nfs4" }))).toBe(homeUnsafe(home));
  });

  /** posixHost's read with the account's PATH a folder of links to this PC's own commands the read runs, but `missing` */
  async function readWithout(home: string, missing: readonly string[]) {
    const bin = join(home, "bin");
    mkdirSync(bin);
    for (const command of ["id", "stat", "awk", "ls", "grep", "uname", "cut", "head", "base64", "tr"]) if (!missing.includes(command)) symlinkSync(Bun.which(command)!, join(bin, command));
    const at = { run: async (script: string) => Bun.spawnSync(["/bin/sh", "-c", script], { env: { HOME: home, PATH: bin } }).stdout.toString() } as unknown as SshConnection;
    return posixHost.descriptors(at).then(() => "read", (error: Error) => error.message);
  }

  it("says which command the account's PATH lacks, never that its home folder is unsafe (#7044)", async () => {
    const { home } = pc();
    expect(await readWithout(home, ["stat"])).toBe(toolMissing("stat"));
  });

  it("keeps a home folder others could change as the refusal when only a command its check does not run is missing", async () => {
    const { home } = pc();
    chmodSync(home, 0o770);
    expect(await readWithout(home, ["base64"])).toBe(homeUnsafe(home));
  });

  it("names, of the commands missing, only those its check runs", async () => {
    const { home } = pc();
    chmodSync(home, 0o770);
    expect(await readWithout(home, ["base64", "stat"])).toBe(toolMissing("stat"));
  });

  // a Mac's check reads the home folder's ACL through ls first
  it.skipIf(process.platform !== "linux")("keeps a ~/.ovis that is a link as the refusal when ls is missing, refused before any ls runs", async () => {
    const { home, ovis } = pc();
    rmSync(ovis, { recursive: true });
    mkdirSync(join(home, "ovis-moved", "bridges"), { recursive: true, mode: 0o700 });
    symlinkSync(join(home, "ovis-moved"), ovis);
    expect(await readWithout(home, ["ls"])).toBe(registryUnsafe(ovis));
  });

  it.skipIf(process.platform !== "darwin")("refuses a path whose ls -led fails, whatever it printed", async () => {
    const { home } = pc();
    // ls prints a clean listing, then fails
    const shimmed = shims(home, { ls: 'case "$1" in -led) /bin/ls "$@"; exit 1;; *) exec /bin/ls "$@";; esac' });
    expect(await read(home, shimmed)).toBe(homeUnsafe(home));
  });

  it.skipIf(process.platform !== "darwin")("refuses an ACL entry that allows another account anything, and nothing else on macOS", async () => {
    const allowed = pc();
    await Bun.$`chmod +a ${"group:everyone allow write"} ${allowed.file}`;
    expect(await read(allowed.home)).toBe(registryUnsafe(allowed.file));
    // a deny entry grants nothing: macOS puts one on every home folder
    const denied = pc();
    await Bun.$`chmod +a ${"group:everyone deny delete"} ${denied.home}`;
    await Bun.$`chmod +a ${"group:everyone deny delete"} ${denied.bridges}`;
    expect(await read(denied.home)).toEqual([registration]);
    // reading alone, or the owner's own rights, change nothing others could use
    const readable = pc();
    await Bun.$`chmod +a ${"group:everyone allow read"} ${readable.file}`;
    await Bun.$`chmod +a ${`user:${(await Bun.$`id -un`.text()).trim()} allow write,append`} ${readable.file}`;
    expect(await read(readable.home)).toEqual([registration]);
    // an inheritable allow on the bridges folder is refused there
    const inheriting = pc();
    await Bun.$`chmod +a ${"group:everyone allow add_file,file_inherit,directory_inherit"} ${inheriting.bridges}`;
    expect(await read(inheriting.home)).toBe(registryUnsafe(inheriting.bridges));
    // an @ is extended attributes, not rights
    const tagged = pc();
    await Bun.$`xattr -w sh.ovis.test 1 ${tagged.file}`;
    expect(await read(tagged.home)).toEqual([registration]);
  });
});

describe.skipIf(process.platform === "win32")("starting a bridge only into a bridges folder of the account's own (#6427)", () => {
  /** posixHost.start on a PC whose home is `home`, as setup starts a bridge there: its answer, or the refusal */
  const start = (home: string) => posixHost.start(ssh(home), { session: undefined, herdrPath: "/bin/true", inspection: { home, registryDir: join(home, ".ovis", "bridges"), platform: process.platform === "darwin" ? "darwin-arm64" : "linux-x64" }, herdr_socket: undefined, start_new_herdr: false } as never).then(() => "started", (error: Error) => error.message);

  it("refuses a bridges folder that is a link, and writes nothing through it", async () => {
    const { home, bridges } = pc();
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere, { mode: 0o700 });
    rmSync(bridges, { recursive: true });
    symlinkSync(elsewhere, bridges);
    expect(await start(home)).toBe(registryUnsafe(bridges));
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("refuses a bridges folder another account could write, and writes nothing in it", async () => {
    const { home, bridges, file } = pc();
    rmSync(file);
    chmodSync(bridges, 0o770);
    expect(await start(home)).toBe(registryUnsafe(bridges));
    expect(readdirSync(bridges)).toEqual([]);
  });

  it("makes a missing ~/.ovis and bridges folder the account's own, and logs there", async () => {
    const { home, ovis } = pc();
    rmSync(ovis, { recursive: true });
    expect(await start(home)).toBe("started");
    const log = join(ovis, "bridges", "bridge.log");
    // the bridge's start runs in the background: its log is opened by the shell before that returns
    expect([statSync(ovis).mode & 0o777, statSync(join(ovis, "bridges")).mode & 0o777, existsSync(log)]).toEqual([0o700, 0o700, true]);
  });

  it("starts herdr, and so its terminals, under the account's own umask, while the bridge's own files stay 0600 (#6891)", async () => {
    const { home, bridges } = pc();
    // the installed bridge, run from this checkout; a herdr that writes down its umask and its bridge, then stops that
    // bridge, which would otherwise wait for a socket that never comes
    const server = join(home, BUNDLE_DIR, "ovis-server"), herdr = join(home, "herdr"), told = join(home, "herdr.umask");
    mkdirSync(dirname(server), { recursive: true });
    writeFileSync(server, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(join(import.meta.dir, "../../remote-entry.ts"))}\n`, { mode: 0o755 });
    writeFileSync(herdr, `#!/bin/sh\nprintf '%s %s\\n' "$(umask)" "$PPID" > ${shellQuote(`${told}.tmp`)} && mv ${shellQuote(`${told}.tmp`)} ${shellQuote(told)}\nkill -KILL "$PPID"\n`, { mode: 0o755 });
    // the PC's sh over SSH under the account's umask, herdr's config in this home alone
    const account = { run: async (script: string) => Bun.$`sh -c ${`umask 027; ${script}`}`.env({ ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, "config") }).nothrow().text() } as unknown as SshConnection;
    await posixHost.start(account, { session: undefined, herdrPath: herdr, inspection: { home, registryDir: bridges, platform: process.platform === "darwin" ? "darwin-arm64" : "linux-x64" }, herdr_socket: undefined, start_new_herdr: false } as never);
    for (let i = 0; i < 300 && !existsSync(told); i++) await Bun.sleep(100);
    const [umask, bridge] = readFileSync(told, "utf8").trim().split(" ");
    const alive = () => { try { process.kill(Number(bridge), 0); return true; } catch { return false; } };
    for (let i = 0; i < 100 && alive(); i++) await Bun.sleep(50);
    // regression (fails on main): herdr ran under the start command's own umask 077
    expect(umask).toBe("0027");
    expect([statSync(join(bridges, "bridge.log")).mode & 0o777, statSync(join(bridges, "herdr.log")).mode & 0o777]).toEqual([0o600, 0o600]);
  }, 60_000);
});

describe.skipIf(process.platform === "win32")("the file system a Linux path is on, read from /proc/self/mountinfo", () => {
  const mountinfo = [
    "22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw",
    "36 22 0:45 / /home rw,relatime shared:2 - xfs /dev/sdb1 rw",
    "37 36 0:46 / /home/a\\040b rw,relatime shared:3 - nfs4 server:/export rw,vers=4.2",
  ].join("\n");
  const type = async (path: string, lines = mountinfo) => (await Bun.$`awk -v p=${path} ${LINUX_MOUNT_TYPE} < ${new Response(`${lines}\n`)}`.nothrow().text()).trim();
  it("finds a path under a mount point the kernel wrote with an escaped space", async () => {
    expect(await type("/home/a b/.ovis")).toBe("nfs4");
  });
  it("takes the longest mount point that holds the path", async () => {
    expect([await type("/home/ab/.ovis"), await type("/srv/x")]).toEqual(["xfs", "ext4"]);
  });
  it("tells nothing when no mount point holds the path, which refuses it", async () => {
    expect(await type("/home/x", "36 22 0:45 / /srv rw - xfs /dev/sdb1 rw")).toBe("");
  });
});

describe.skipIf(process.platform === "win32")("a macOS ACL, read from ls -led as macOS prints it", () => {
  // each listing as ls -led printed it on a Mac (macOS 27.0.1), owner ea
  const listings: [string, string, "safe" | "refused"][] = [
    ["a home folder, with the deny entry macOS puts on every one", "drwxr-x---+ 83 ea  staff  2656 Dec 11 09:48 /Users/ea\n 0: group:everyone deny delete", "safe"],
    ["no ACL", "-rw-------  1 ea  staff  0 Dec 11 22:40 a1.json", "safe"],
    ["extended attributes alone", "-rw-r--r--@ 1 ea  wheel  0 Dec 11 22:40 xattr_only", "safe"],
    ["a deny entry and an allow of reading alone", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 multi\n 0: group:everyone deny delete\n 1: group:everyone allow read", "safe"],
    ["the owner's own allow", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 owner_write\n 0: user:ea allow write,append", "safe"],
    ["an allow of writing to everyone", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 everyone_write\n 0: group:everyone allow write", "refused"],
    ["an allow of deleting, changing permissions and the owner to a group", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 staff_delete\n 0: group:staff allow delete,writesecurity,chown", "refused"],
    ["a folder's inheritable allow of adding and deleting entries", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 inherit_dir\n 0: group:everyone allow add_file,delete_child,file_inherit,directory_inherit", "refused"],
    ["an inherited allow of writing", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 inherit_dir/child\n 0: group:everyone inherited allow write", "refused"],
    ["an allow flagged limit_inherit", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 limit_dir\n 0: group:everyone allow add_file,file_inherit,limit_inherit", "refused"],
    ["an allow flagged only_inherit", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 only_dir\n 0: group:everyone allow add_file,file_inherit,only_inherit", "refused"],
    ["a refused entry among safe ones", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 multi\n 0: group:everyone deny delete\n 1: group:everyone allow read\n 2: group:staff allow append", "refused"],
    ["a line that is not an entry", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 odd\n 0: something unexpected here", "refused"],
    ["no listing at all (ls failed)", "", "refused"],
    ["an allow of a right macOS does not name", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 odd\n 0: group:everyone allow frobnicate", "refused"],
    ["a deny of a right macOS does not name", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 odd\n 0: group:everyone deny frobnicate", "refused"],
    ["an allow of reading, listing, searching and executing to everyone", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 dir\n 0: group:everyone allow list,search,read,execute,readattr,readextattr,readsecurity", "safe"],
    ["a first line that is not one ls -l prints", "something else entirely\n 0: group:everyone deny delete", "refused"],
  ];
  for (const [name, listing, verdict] of listings) it(`takes ${name} for ${verdict}`, async () => {
    const judged = await Bun.$`awk ${MACOS_ACL} < ${new Response(listing ? `${listing}\n` : "")}`.nothrow().quiet();
    expect(judged.exitCode === 0 ? "safe" : "refused").toBe(verdict);
  });
});

describe("a Windows PC's inspect, as SshConnection sends it", () => {
  it("leaves room for the SSH mux request on macOS as well as cmd.exe's 8191 character limit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-inspect-"));
    homes.push(dir);
    const ssh = new SshConnection({ destination: "windows-pc" }, dir);
    const commands: string[] = [];
    spyOn(ssh as unknown as { exec(args: string[]): Promise<string> }, "exec").mockImplementation(async (args) => {
      const command = args.at(-1)!;
      if (!command.startsWith("powershell ")) return "";
      commands.push(command);
      return commands.length === 1 ? "Windows\nAMD64\nC:\\Users\\u\nC:\\Roaming\n\nC:\\Local\n\n" : "";
    });
    try { await windowsHost.inspect(ssh); } finally { ssh.close(); }
    expect(commands).toHaveLength(2);
    // Reserve 2 KiB of the 8 KiB control socket buffer for the rest of the mux request.
    for (const command of commands) expect(command.length).toBeLessThan(6 * 1024);
  });
});

describe("a Windows PC's bridge start, as SshConnection sends it", () => {
  it("fits on cmd.exe's command line (8191 characters), its folder checks included", async () => {
    const ssh = new SshConnection({ destination: "windows-pc" }, mkdtempSync(join(tmpdir(), "ovis-start-")));
    let command = "";
    spyOn(ssh as unknown as { exec(args: string[]): Promise<string> }, "exec").mockImplementation(async (args: string[]) => { command = args.at(-1)!; return ""; });
    // a long profile name, as some accounts have
    const home = "C:\\Users\\a-rather-long-account-name";
    await windowsHost.start(ssh, { session: "work", herdrPath: "C:\\Users\\a-rather-long-account-name\\AppData\\Local\\Programs\\Herdr\\bin\\herdr.exe", inspection: { home, platform: "win32-x64", runtimeDir: `${home}\\AppData\\Local\\herdr-web-ui\\remote-v61` }, headless: true } as never);
    expect(command.startsWith("powershell ")).toBe(true);
    expect(command.length).toBeLessThan(8191);
  });
});

describe("a PC's registry refusal past host detection", () => {
  it("keeps a Windows PC's refusal with its path, never the error of the POSIX shell tried before it", async () => {
    const path = "C:\\Users\\u\\.config\\herdr-web-ui\\bridges\\a1.json";
    const ssh = {
      run: async () => { throw new Error("'uname' is not recognized as an internal or external command, operable program or batch file."); },
      runPowerShell: async (script: string) => script.includes("PROCESSOR_ARCHITECTURE")
        ? ["Windows", "AMD64", "C:\\Users\\u", "C:\\Users\\u\\AppData\\Roaming", "", "C:\\Users\\u\\AppData\\Local", ""].join("\n")
        : `UNSAFE ${path}\n`,
    } as unknown as SshConnection;
    expect(await detectHost(ssh).then(() => "detected", (error: Error) => error.message)).toBe(registryUnsafe(path));
  });

  // a real POSIX shell's refusal: none on Windows
  it.skipIf(process.platform === "win32")("keeps a POSIX PC's refused home folder, never trying the Windows shell of a PC that answers both", async () => {
    const { home } = pc();
    chmodSync(home, 0o775);
    let windowsAsked = false;
    const ssh = {
      run: async (script: string) => (await Bun.$`sh -c ${script}`.env({ ...process.env, HOME: home }).nothrow().text()),
      // a PC whose Windows shell answers too, with a registry of its own it would read
      runPowerShell: async () => { windowsAsked = true; return ["Windows", "AMD64", "C:\\Users\\u", "C:\\Users\\u\\AppData\\Roaming", "", "C:\\Users\\u\\AppData\\Local", "", ""].join("\n"); },
    } as unknown as SshConnection;
    try {
      expect(await detectHost(ssh).then(() => "detected", (error: Error) => error.message)).toBe(homeUnsafe(home));
      expect(windowsAsked).toBe(false);
    } finally { chmodSync(home, 0o700); }
  });
});

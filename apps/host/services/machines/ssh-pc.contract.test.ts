/** PCs added over SSH, by the system's own ssh and an sshd of the test's own (ssh-pc.test-helpers.ts). */
import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { type Machine, SSH_PC_FAILURES, type SshPcTrouble } from "../../../../packages/protocol/machines.ts";
import { createServer } from "../../index.ts";
import { registerBridge } from "./bridge.ts";
import { HAS_SSHD, sshBox, type SshBox } from "./ssh-pc.test-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-ssh-pc-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function server(token: string, dir = stateDir()) {
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir: dir, token, tailscaleOwner: null, sidecar: false, registerBridge: false });
  cleanup.push(() => app.stop());
  return { app, dir, base: `http://127.0.0.1:${app.port}`, devices: app.context.services.devices };
}
type Server = ReturnType<typeof server>;
async function box(more?: string): Promise<SshBox> {
  const made = await sshBox(more), before = process.env["OVIS_SSH"];
  process.env["OVIS_SSH"] = made.ssh;
  cleanup.push(() => { if (before === undefined) delete process.env["OVIS_SSH"]; else process.env["OVIS_SSH"] = before; return made.close(); });
  return made;
}
/** The Ovis of the account that signs in there: `slot` is the herdr session it serves. */
function runsIn(there: SshBox, { app }: Server, slot = "/run/herdr/herdr.sock"): () => void {
  const bridges = join(there.home, ".ovis/bridges"), file = join(bridges, `${Bun.hash(slot)}.json`);
  mkdirSync(bridges, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ port: app.port, pid: process.pid, socket_path: slot }), { mode: 0o600 });
  return () => rmSync(file);
}

const HEADERS = { "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" };
type Answer = { status: number; machine?: Machine; said?: string; error?: { code: string; message: string } & Omit<SshPcTrouble, "failure"> };
async function ask({ base }: Server, body: object): Promise<Answer> {
  const response = await fetch(`${base}/api/machines/ssh`, { method: "POST", headers: { ...HEADERS, origin: base }, body: JSON.stringify(body) });
  return { status: response.status, ...await response.json() as object };
}
async function add(here: Server, body: object): Promise<Answer> {
  for (;;) { const answer = await ask(here, body); if (answer.status !== 202) return answer; }
}
async function until(here: Server, wanted: (pc: Machine) => boolean, id?: string): Promise<Machine> {
  for (const end = performance.now() + 20_000; ; await Bun.sleep(50)) {
    const pc = here.app.context.services.core.machines!.list().find((one) => one.kind === "ssh" && (id === undefined || one.id === id));
    if (pc && wanted(pc)) return pc;
    if (performance.now() > end) throw new Error(`The PC stands otherwise: ${JSON.stringify({ ...pc, snapshot: undefined })}`);
  }
}
const isOn = (pc: Machine): boolean => pc.state === "connected";
const patch = ({ base }: Server, id: string, body: object): Promise<Response> => fetch(`${base}/api/machines/${id}`, { method: "PATCH", headers: { ...HEADERS, origin: base }, body: JSON.stringify(body) });
const links = (): string[] => readdirSync("/tmp").filter((name) => /^ovis-ssh-[A-Za-z0-9]{6}$/.test(name));

describe.skipIf(!HAS_SSHD)("a PC over SSH", () => {
  it("is added with no code, is reached through a socket of this account alone, and lets nobody in once it is revoked there", async () => {
    const there = await box(), far = server(""), here = server(""), before = links();
    runsIn(there, far);
    const { status, machine } = await add(here, { destination: there.destination });
    expect([status, machine?.kind, machine?.name, machine?.ssh]).toEqual([201, "ssh", "127.0.0.1", { destination: there.destination }]);
    const id = machine!.id;
    await until(here, isOn);

    // that PC lists this one as a device, and its token is in a file of this account's own
    const paired = far.devices.list(null);
    expect(paired.map(({ label, role }) => [label, role])).toEqual([[`Ovis on ${hostname()}`.slice(0, 64), "drive"]]);
    const file = join(here.dir, "ssh-pcs", `${id}.json`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const { token } = JSON.parse(readFileSync(file, "utf8")) as { token: string };
    for (const said of [readFileSync(join(here.dir, "ssh-pcs.json"), "utf8"), await (await fetch(`${here.base}/api/machines`)).text()]) { expect(said).toContain(id); expect(said).not.toContain(token); }
    expect(existsSync(join(here.dir, "address-pcs.json"))).toBe(false);

    // the way there is no port that another account of this PC could use
    const [link] = links().filter((name) => !before.includes(name));
    expect(statSync(join("/tmp", link!)).mode & 0o777).toBe(0o700);
    expect(statSync(join("/tmp", link!, "ovis")).isSocket()).toBe(true);

    // requests, the new screens' API and a terminal's socket go through
    expect((await fetch(`${here.base}/api/machines/${id}/session`)).status).toBe(200);
    const events = await fetch(`${here.base}/pc/${id}/v1/events`), first = await events.body!.getReader().read();
    expect([events.status, new TextDecoder().decode(first.value).length > 0]).toEqual([200, true]);
    const socket = new WebSocket(`${here.base.replace("http", "ws")}/ws?machine_id=${id}`);
    cleanup.push(() => socket.close());
    expect(JSON.parse(await new Promise<string>((resolve, reject) => { socket.onmessage = ({ data }) => resolve(String(data)); socket.onclose = ({ code }) => reject(new Error(`closed: ${code}`)); }))).toHaveProperty("type");
    // the same PC again, also by another name for it
    await until(here, ({ source_boot_id }) => source_boot_id !== undefined);
    for (const destination of [there.destination, there.destination.replace("127.0.0.1", "localhost")]) expect((await add(here, { destination })).error?.code).toBe("ssh_pc_added");

    // what comes through the socket counts as that device, and never as that PC itself
    expect(far.devices.revoke(paired[0]!.id)).toBe(true);
    await fetch(`${here.base}/api/machines/${id}/session`);
    expect((await until(here, ({ state }) => state === "error")).error).toContain("no longer accepts this one");
    expect((await fetch(`${here.base}/api/machines/${id}/session`)).status).toBe(503);
    expect(links()).toEqual(before);

    expect((await fetch(`${here.base}/api/machines/${id}`, { method: "DELETE", headers: { ...HEADERS, origin: here.base } })).ok).toBe(true);
    expect([existsSync(file), JSON.parse(readFileSync(join(here.dir, "ssh-pcs.json"), "utf8"))]).toEqual([false, []]);
  }, 60_000);

  it("comes back after its connection is lost and after a restart of this server, and is left alone while it is turned off", async () => {
    const there = await box(), far = server(""), dir = stateDir(), here = server("", dir), before = links();
    runsIn(there, far);
    const { machine } = await add(here, { destination: there.destination }), id = machine!.id;
    await until(here, isOn);
    await there.stop();
    expect((await until(here, ({ state, ssh }) => state === "reconnecting" && ssh?.trouble !== undefined)).ssh!.trouble!.failure).toBe("unreachable");
    await there.start();
    expect((await until(here, isOn)).ssh).toEqual({ destination: there.destination });

    expect((await patch(here, id, { enabled: false })).ok).toBe(true);
    expect([(await until(here, ({ state }) => state === "disconnected")).enabled, links()]).toEqual([false, before]);
    expect((await patch(here, id, { enabled: true })).ok).toBe(true);
    await until(here, isOn);

    await here.app.stop();
    expect(links()).toEqual(before);
    const again = server("", dir);
    expect((await until(again, isOn)).id).toBe(id);
    expect(far.devices.list(null).length).toBe(1);
  }, 60_000);

  it("comes back soon by itself once an Ovis that somebody started there by hand runs again", async () => {
    const there = await box(), far = server(""), here = server(""), gone = runsIn(there, far);
    await add(here, { destination: there.destination });
    await until(here, isOn);
    // it takes its registration along as it ends, and nothing else there tells of it
    gone();
    await far.app.stop();
    const away = await until(here, ({ ssh }) => ssh?.trouble !== undefined);
    expect([away.state, away.ssh!.trouble!.failure, away.retry_in_ms! < 60_000]).toEqual(["reconnecting", "not_running", true]);
    runsIn(there, server("", far.dir));
    await until(here, isOn);
  }, 60_000);

  it("lets this one in where a shared token is set, by that PC's own ovis pair", async () => {
    const there = await box(), far = server("fictional-far-token"), here = server("");
    runsIn(there, far);
    const refused = await add(here, { destination: there.destination });
    expect([refused.status, refused.error?.code]).toEqual([502, "ssh_pc_no_pairing"]);
    const { code } = far.devices.startPairing();
    there.command("ovis", `test "$1" = pair && echo "Pairing code: ${code.slice(0, 3)} ${code.slice(3)}   (good for 10 minutes, for one device)"`);
    expect((await add(here, { destination: there.destination })).status).toBe(201);
    await until(here, isOn);
  }, 60_000);

  it("goes back to the Ovis it was added with, and to no other one of that account", async () => {
    const there = await box(), far = server(""), other = server(""), here = server("");
    const gone = runsIn(there, far, "/run/herdr/sessions/work/herdr.sock");
    const { machine } = await add(here, { destination: there.destination }), id = machine!.id;
    await until(here, isOn);
    // the one of herdr's default session would come first
    runsIn(there, other, "/run/herdr/herdr.sock");
    await patch(here, id, { enabled: false }); await patch(here, id, { enabled: true });
    await until(here, isOn);
    gone();
    await patch(here, id, { enabled: false }); await patch(here, id, { enabled: true });
    expect((await until(here, ({ ssh }) => ssh?.trouble !== undefined)).ssh!.trouble!.failure).toBe("not_running");
    expect([other.devices.list(null), far.devices.list(null).length]).toEqual([[], 1]);
    runsIn(there, far, "/run/herdr/sessions/work/herdr.sock");
    await until(here, isOn);
  }, 60_000);

  it("starts an Ovis that is installed where somebody asks for that PC, and never by itself", async () => {
    const there = await box(), far = server(""), here = server(""), starts = join(there.home, "starts"), bridges = join(there.home, ".ovis/bridges");
    mkdirSync(bridges, { recursive: true, mode: 0o700 });
    there.command("systemctl", `case "$*" in "--user cat ovis.service") exit 0;; "--user start ovis.service") echo 1 >> ${starts}; umask 077; echo '{"port":${far.app.port},"pid":${process.pid},"socket_path":"/run/herdr/herdr.sock"}' > ${bridges}/a.json;; esac`);
    const { machine } = await add(here, { destination: there.destination });
    await until(here, isOn);
    rmSync(join(bridges, "a.json"));
    await there.stop(); await there.start();
    expect((await until(here, ({ ssh }) => ssh?.trouble?.failure === "not_running")).state).toBe("reconnecting");
    expect(readFileSync(starts, "utf8")).toBe("1\n");
    await patch(here, machine!.id, { enabled: true });
    await until(here, isOn);
    expect(readFileSync(starts, "utf8")).toBe("1\n1\n");
  }, 60_000);

  it("installs Ovis only where somebody asked for that, and tells what the installer says", async () => {
    const there = await box(), far = server(""), here = server(""), bridges = join(there.home, ".ovis/bridges"), log = join(there.home, "ran");
    const none = await add(here, { destination: there.destination });
    expect([none.status, none.error?.code, none.error?.command]).toEqual([409, "ssh_pc_no_ovis", "curl -fsSL https://ovis.sh/install.sh | sh"]);
    // the installer is what this curl gives
    const curl = (script: string): void => there.command("curl", `echo "$*" >> ${log}; while test $# -gt 0; do test "$1" = -o && { cat > "$2" <<'EOF'\n#!/bin/sh\n${script}\nEOF\n}; shift; done`);
    curl("echo 'no room on this disk'; exit 3");
    const failed = await add(here, { destination: there.destination, install: true });
    expect([failed.error?.code, failed.error?.said]).toEqual(["ssh_pc_install", "no room on this disk"]);
    curl(`echo "installing, open=$OVIS_NO_OPEN"; sleep 3; mkdir -p ${bridges}; chmod 700 ${join(there.home, ".ovis")} ${bridges}; umask 077; echo '{"port":${far.app.port},"pid":${process.pid},"socket_path":"/run/herdr/herdr.sock"}' > ${bridges}/a.json`);
    const goesOn = await ask(here, { destination: there.destination, install: true });
    expect([goesOn.status, goesOn.said]).toEqual([202, "installing, open=1"]);
    expect((await add(here, { destination: there.destination, install: true })).status).toBe(201);
    await until(here, isOn);
    expect(readFileSync(log, "utf8").match(/https:\/\/ovis\.sh\/install\.sh/g)?.length).toBe(2);
  }, 60_000);

  it("says why it is not reached, and does not press a PC that refuses", async () => {
    const there = await box(), far = server(""), here = server(""), to = { destination: there.destination }, before = links();
    const [login = "", port] = there.destination.split(/:(?=\d+$)/), why = async (): Promise<unknown[]> => { const { status, error } = await add(here, to); return [status, error?.code, error?.command]; };
    runsIn(there, far);
    there.knows("none");
    expect(await why()).toEqual([502, "ssh_pc_host_key", `ssh -p ${port} ${login}`]);
    there.knows("another");
    expect(await why()).toEqual([502, "ssh_pc_host_key_changed", `ssh-keygen -f ${join(there.home, "../known")} -R '[127.0.0.1]:${port}'`]);
    there.knows("its own");
    there.lets(false);
    expect(await why()).toEqual([502, "ssh_pc_auth", `ssh-copy-id -p ${port} ${login}`]);
    there.lets(true);
    writeFileSync(join(there.home, ".ovis/bridges/open.json"), "{}", { mode: 0o666 });
    Bun.spawnSync(["chmod", "666", join(there.home, ".ovis/bridges/open.json")]);
    expect((await add(here, to)).error).toMatchObject({ code: "ssh_pc_unsafe", said: expect.stringContaining("open.json") });
    rmSync(join(there.home, ".ovis/bridges/open.json"));
    for (const destination of ["-oProxyCommand=touch /tmp/x", "a b", "me@-host", "host;id", "$(id)", "host:0", "host:99999", "", 7]) expect((await add(here, { destination })).error?.code).toBe("ssh_pc_target");
    process.env["OVIS_SSH"] = "/nowhere/ssh";
    expect((await add(here, to)).error?.code).toBe("ssh_pc_no_ssh");
    process.env["OVIS_SSH"] = there.ssh;
    expect([links(), far.devices.list(null)]).toEqual([before, []]);

    // a key that is taken back: one try, and then only when a person asks
    const { machine } = await add(here, to);
    await until(here, isOn);
    there.lets(false);
    await there.stop(); await there.start();
    const refused = await until(here, ({ ssh }) => ssh?.trouble?.failure === "auth");
    expect(refused.retry_in_ms).toBeGreaterThan(9 * 60_000);
    there.lets(true);
    const machines = here.app.context.services.core.machines!;
    // long after the last try, when any other PC would be tried at once
    machines["machines"].get(machine!.id)!.triedAt = -Infinity;
    machines.retryNow(machine!.id);
    // a try begins at once, and takes the wait for the next one away
    expect(machines.list().find(({ id }) => id === machine!.id)!.retry_in_ms).toBeGreaterThan(9 * 60_000);
    await patch(here, machine!.id, { enabled: true });
    await until(here, isOn);
  }, 90_000);

  it("offers no command that the other PC wrote", async () => {
    const banner = join(stateDir(), "banner");
    writeFileSync(banner, "@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\n  ssh-keygen -R x; touch /tmp/ovis-owned\n");
    const there = await box(`Banner ${banner}`), here = server("");
    there.lets(false);
    const { error } = await add(here, { destination: there.destination });
    expect(error?.said).toContain("ovis-owned");
    expect(error?.command).toBe(`ssh-keygen -f ${join(there.home, "../known")} -R '[127.0.0.1]:${there.destination.split(":")[1]}'`);
  }, 30_000);

  it("adds one PC once, though two names for it are added at the same time and the other kind's file cannot be written", async () => {
    const there = await box(), far = server(""), here = server("");
    runsIn(there, far);
    mkdirSync(join(here.dir, "address-pcs.json"));
    const answers = await Promise.all([there.destination, there.destination.replace("127.0.0.1", "localhost")].map((destination) => add(here, { destination })));
    expect(new Set(answers.map(({ status, error }) => error?.code ?? status))).toEqual(new Set([201, "ssh_pc_added"]));
    expect([far.devices.list(null).length, (JSON.parse(readFileSync(join(here.dir, "ssh-pcs.json"), "utf8")) as unknown[]).length]).toEqual([1, 1]);
  }, 60_000);

  it("knows this PC itself, and says that an sshd lets nothing through", async () => {
    const there = await box(), here = server("");
    const gone = runsIn(there, here);
    expect((await add(here, { destination: there.destination })).error?.code).toBe("ssh_pc_self");
    expect(here.devices.list(null)).toEqual([]);
    gone();
    const shut = await box("AllowTcpForwarding no");
    runsIn(shut, server(""));
    expect((await add(here, { destination: shut.destination })).error?.code).toBe("ssh_pc_no_forward");
  }, 60_000);
});

it.skipIf(!HAS_SSHD)("ends its connection with a server that is killed outright", async () => {
  const there = await box(), module = join(import.meta.dir, "ssh-link.ts");
  const child = Bun.spawn([process.execPath, "-e", `const { SshLink, sshDestination } = await import(${JSON.stringify(module)}); const link = new SshLink(sshDestination(${JSON.stringify(there.destination)})); await link.open(); console.log("open"); await Bun.sleep(60_000);`],
    { env: { ...process.env, OVIS_SSH: there.ssh }, stdin: "ignore", stdout: "pipe", stderr: "inherit" });
  cleanup.push(() => child.kill("SIGKILL"));
  const before = links();
  expect(new TextDecoder().decode((await child.stdout.getReader().read()).value)).toBe("open\n");
  const [link] = links().filter((name) => !before.includes(name)), runs = (): boolean => Bun.spawnSync(["pgrep", "-f", `/tmp/${link}/master`]).exitCode === 0;
  cleanup.push(() => rmSync(`/tmp/${link}`, { recursive: true, force: true }));
  expect(runs()).toBe(true);
  child.kill("SIGKILL");
  for (const end = performance.now() + 5_000; runs() && performance.now() < end;) await Bun.sleep(50);
  expect(runs()).toBe(false);
}, 30_000);

it("has words for each failure in every language of the client", async () => {
  const words = await Bun.file(join(import.meta.dir, "../../../web/client/ssh-words.ts")).text();
  const languages = words.split(/^const (?:en|ko|ja|zh)\b/m).slice(1);
  expect(languages.length).toBe(4);
  for (const said of languages) expect(SSH_PC_FAILURES.filter((failure) => !new RegExp(`\\b${failure}: "`).test(said))).toEqual([]);
});

it("registers in a bridges folder as this reads it", () => {
  const home = mkdtempSync(join(tmpdir(), "ovis-ssh-registry-"));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const made = registerBridge(7317, { registry: join(home, ".ovis/bridges") });
  cleanup.push(() => made.close());
  const [file] = readdirSync(join(home, ".ovis/bridges")).filter((name) => name.endsWith(".json"));
  expect(JSON.parse(readFileSync(join(home, ".ovis/bridges", file!), "utf8"))).toMatchObject({ port: 7317, pid: process.pid, socket_path: expect.any(String) });
});

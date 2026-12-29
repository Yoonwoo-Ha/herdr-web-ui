import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lineTo } from "./core-line.ts";
import { core } from "./core.ts";

type Call = { method: string; params: Record<string, unknown> };
const ends: (() => void)[] = [];
afterEach(() => { for (const end of ends.splice(0)) end(); });

/** A herdr-core that reaches the machine `lab`, and answers each call as `answers` says. */
function hub(answers: Record<string, unknown>) {
  const folder = mkdtempSync(join(tmpdir(), "next-line-")), socket = join(folder, "core.sock"), calls: Call[] = [];
  const all = { "machine.list": { machines: [{ id: "m1", name: "lab", version: "0.1.23" }] }, ...answers } as Record<string, unknown>;
  const server = Bun.listen({ unix: socket, socket: { data(connection, line) {
    const { method, params } = JSON.parse(line.toString()) as Call;
    if (method !== "machine.list") calls.push({ method, params });
    connection.end(`${JSON.stringify({ result: all[method] })}\n`);
  } } });
  ends.push(() => { server.stop(true); rmSync(folder, { recursive: true }); });
  return { socket, calls, all };
}
const terminal = (address: string, more: object = {}) => ({ address, state: "live", cwd: "/srv", labels: {}, records: {}, ...more });

it("shows the terminals of another machine alone, by the addresses they have there, and reads nothing of them on this PC", async () => {
  const { socket, calls } = hub({ "doc.get": { version: 0 }, "server.status": { version: "9" }, "terminal.list": { terminals: [terminal("t1"), terminal("lab/t1", { name: "api" }), terminal("lab/t2", { parent: "lab/t1" }), terminal("labs/t3")] } });
  const lab = core(socket, undefined, { name: "lab", id: "m1" }), { version, panes } = await lab.read();
  expect([version, panes.map(({ id }) => id), lab.elsewhere]).toEqual(["0.1.23", ["t1", "t2"], "lab"]);
  expect(calls.every(({ params }) => params["on"] === "m1")).toBe(true);
});

it("runs a program on the machine it stands for alone, and none for this PC", async () => {
  const { socket, calls, all } = hub({ "machine.exec": { code: 0, stdout: btoa("said"), timed_out: false, truncated: false } }), lab = core(socket, undefined, { name: "lab", id: "m1" });
  expect(await lab.exec!(["/bin/true"])).toEqual({ code: 0, out: Buffer.from("said"), cut: false });
  expect(calls).toEqual([{ method: "machine.exec", params: { argv: ["/bin/true"], env: { LC_ALL: "C" }, timeout: 20, on: "m1" } }]);
  all["machine.exec"] = { stdout: "", timed_out: true, truncated: false };
  await expect(lab.exec!(["/bin/true"])).rejects.toThrow("too long");
  expect(core(socket).exec).toBeUndefined();
});

it("types only into the machine it was opened for: a name may be another one's by now", async () => {
  const { socket, calls, all } = hub({ "terminal.label": terminal("lab/t1"), "terminal.kill": terminal("t1") }), line = lineTo(socket, { name: "lab", id: "m1" });
  expect(await line.ask("terminal.label", { terminal: "t1", labels: {} })).toMatchObject({ address: "t1" });
  expect(calls).toEqual([{ method: "terminal.label", params: { terminal: "m1/t1", labels: {} } }]);
  // an answer about this PC's own terminal is none
  await expect(line.ask("terminal.kill", { terminal: "t1" })).rejects.toThrow("another machine");
  all["machine.list"] = { machines: [{ id: "m2", name: "lab", version: "0.1.23" }] };
  await expect(line.ask("terminal.label", { terminal: "t1", labels: {} })).rejects.toThrow("no machine lab");
  all["machine.list"] = { machines: [{ id: "m1", name: "lab", version: "0.1.22" }] };
  await expect(line.ask("terminal.label", { terminal: "t1", labels: {} })).rejects.toThrow("too old");
  // who may not any more, while the machines are looked up, changes nothing
  all["machine.list"] = { machines: [{ id: "m1", name: "lab", version: "0.1.23" }] };
  const access = new AbortController(), late = line.ask("terminal.kill", { terminal: "t1" }, access.signal);
  access.abort();
  await expect(late).rejects.toThrow("aborted");
  expect(calls).toHaveLength(2);
});

it("tells whose programs end with the last login, and when all did at once: asked for only where another process holds them", async () => {
  const died = Date.now() - 60_000, now = (more: object) => ({ version: "0.1.23", ...more });
  const { socket, calls, all } = hub({ "doc.get": { version: 0 }, "server.status": now({ holders: [{ instance: "a" }, { instance: "b" }] }), "terminal.list": { terminals: [terminal("t1", { state: "finished", reason: "exited", finished_ms: died })] } });
  let heard = 0;
  const here = core(socket, undefined, null, () => heard), told = async () => { const { logout, lost } = await here.read(); return { logout, lost }; }, asked = () => calls.filter(({ params }) => params["all"]).length;
  expect([await told(), await told(), asked()]).toEqual([{ logout: undefined, lost: undefined }, { logout: undefined, lost: undefined }, 1]);
  all["server.status"] = now({ holders: [{ instance: "b" }], keeps_running_after_logout: false, logout_linger_user: "me" });
  all["terminal.list"] = { terminals: [terminal("t2", { state: "finished", reason: "holder_lost", finished_ms: died }), terminal("lab/t1", { state: "finished", reason: "holder_lost", finished_ms: died + 1 })] };
  expect([await told(), await told(), asked()]).toEqual([{ logout: { user: "me" }, lost: died }, { logout: { user: "me" }, lost: died }, 2]);
  // of one that has a shell again only who listened knows
  heard = died + 50;
  expect((await told()).lost).toBe(died);
  // and it is the same loss once they are gone
  all["server.status"] = now({ holders: [{ instance: "c" }] });
  all["terminal.list"] = { terminals: [] };
  expect([(await told()).lost, asked()]).toEqual([died, 3]);
  heard = died + 30_000;
  expect((await told()).lost).toBe(heard);
  // of another machine it is known whether they stay, and not when they were lost
  all["machine.list"] = { machines: [{ id: "m1", name: "lab", version: "0.1.23", keeps_running_after_logout: false, logout_linger_user: "lab" }] };
  const { logout, lost } = await core(socket, undefined, { name: "lab", id: "m1" }).read();
  expect([logout, lost]).toEqual([{ user: "lab" }, undefined]);
});

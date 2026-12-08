import { afterEach, expect, spyOn, test } from "bun:test";
import { bounded, relayConnection, relayDevice } from "../relay/test-helpers.ts";
import { ACCOUNT, createListedPc } from "./listed-pc.test-helpers.ts";
import { ask } from "./pairing.test-helpers.ts";

const closes: (() => void)[] = [];
afterEach(() => { for (const close of closes.splice(0)) close(); });

async function peers() {
  const pc = await createListedPc(close => closes.push(close));
  const { fixture, serverId, device } = pc;
  const { core } = fixture.app.context.services;
  const connect = async (credentials: typeof device) => {
    const link = await relayConnection(fixture, { serverId, websocket: core.socketHandlers });
    expect(await link.auth(credentials)).toMatchObject({ role: "drive" });
    return link;
  };
  // a device paired to this PC with a code, which no account vouched for
  return { ...pc, machines: core.machines, connect, account: await connect(device), paired: await connect(await relayDevice(fixture)) };
}

test("paired access: a listed device can reach an SSH machine through the PC", async () => {
  const { account, paired, machines } = await peers();
  if (!machines) throw new Error("Missing machine manager");
  using remote = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    return new URL(request.url).pathname === "/api/system" && request.headers.get("authorization") === "Bearer remote-key"
      ? Response.json({ host: "ssh-test" }) : new Response(null, { status: 403 });
  } });
  const endpoint = spyOn(machines, "endpoint").mockImplementation(id =>
    id === "ssh-remote" ? { url: remote.url.origin, token: "remote-key" } : undefined);
  const read = async (link: typeof paired) => {
    const { status, body } = await ask(link, "/api/machines/ssh-remote/system");
    return { status, body };
  };
  try {
    const expected = await read(paired);
    expect(expected).toEqual({ status: 200, body: { host: "ssh-test" } });
    expect(await read(account)).toEqual(expected);
  } finally { endpoint.mockRestore(); }
});

test.each([
  ["POST", "/api/auth", 403, "device_key_required"],
  ["POST", "/api/devices/tailnet-nodes/block", 403, "local_required"],
  ["POST", "/api/devices/revoke-all", 403, "local_required"],
  ["POST", "/api/devices/pair/start", 403, "account_required"],
  ["POST", "/api/alerts/webhook", 400, "method_not_allowed"],
  ["PUT", "/api/alerts/webhook", 400, "invalid_webhook"],
  ["DELETE", "/api/alerts/webhook", 204, undefined],
  ["GET", "/api/machines?verify_source_boot=ssh-remote", 404, "machine_not_found"],
] as const)("paired access: a listed device gets the same answer to %s %s", async (method, path, status, code) => {
  const { account, paired } = await peers();
  const result = async (link: typeof paired) => {
    const response = await ask(link, path, method === "GET" ? {} : { method, body: {} });
    return { status: response.status, code: response.body.error?.code };
  };
  expect(await result(paired)).toEqual({ status, code });
  expect(await result(account)).toEqual({ status, code });
});

test("paired access: a listed device opens the machine event stream as a paired device does", async () => {
  const { account, paired } = await peers();
  const opened = async (link: typeof paired) => {
    const response = await link.open("/api/machines/events?compact_agents=1").response;
    const answer = { status: response.status, type: response.headers.get("content-type") };
    await response.body?.cancel();
    return answer;
  };
  expect(await opened(paired)).toEqual({ status: 200, type: "text/event-stream" });
  expect(await opened(account)).toEqual({ status: 200, type: "text/event-stream" });
});

test("paired access: a listed device receives the same remote roster over /ws", async () => {
  const { account, paired, machines } = await peers();
  const local = machines?.list().find(machine => machine.id === "local");
  if (!machines || !local) throw new Error("Missing local machine");
  const subscription = spyOn(machines, "subscribe").mockImplementation(tell => {
    tell({ type: "machines", machines: [local, { ...local, id: "ssh-remote", kind: "ssh" }] });
    return () => {};
  });
  const roster = async (link: typeof paired) => {
    const socket = link.openSocket();
    await socket.opened;
    socket.send({ type: "machine-events", enabled: true });
    const message = await socket.until(frame => frame.type === "machine-event" && frame.event.type === "machines");
    return message.type === "machine-event" && message.event.type === "machines" && message.event.machines.map(machine => machine.id);
  };
  try {
    expect(await roster(paired)).toEqual(["local", "ssh-remote"]);
    expect(await roster(account)).toEqual(["local", "ssh-remote"]);
  } finally { subscription.mockRestore(); }
});

test("paired access: removing a listed device ends its relay session and prevents a new one", async () => {
  const { account, paired, device, service, fixture, serverId } = await peers();
  expect((await ask(account, "/api/preferences")).status).toBe(200);
  service.removeDevice(ACCOUNT, device.publicKey);
  expect(await fixture.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  expect(await bounded(account.serverError)).toBe("auth_revoked");
  const retry = await relayConnection(fixture, { serverId });
  await expect(retry.auth(device)).rejects.toThrow("Relay closed before admission");
  expect(await bounded(retry.serverError)).toBe("auth_failed");
  expect((await ask(paired, "/api/preferences")).status).toBe(200);
});

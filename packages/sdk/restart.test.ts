import { afterEach, expect, it } from "bun:test";
import { createHttpTransport, createOvisClient, OvisError, toSafeErrorPayload, type OvisClientHttpOptions } from "./index.ts";
import { SDK_CALLS } from "./calls.ts";
import { OVIS_SDK_SURFACE } from "./surface-registry.ts";
import { TASK_PATH } from "../protocol/native-task.ts";

type Answer = (path: string, body: Record<string, unknown>) => Response | Promise<Response>;
const health = () => Response.json({ ok: true, bridge_protocol: 1 });
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

/** One address at which an Ovis goes away and comes back. `seen` holds every request but the health checks, `shown` what each one was let to know. */
function address() {
  const shown: { readonly path: string; readonly authorization: string | null }[] = [];
  const seen: { readonly path: string; readonly body: string }[] = [];
  let server: ReturnType<typeof Bun.serve> | undefined;
  let port = 0;
  const up = (answer: Answer, look: () => Response = health) => {
    server = Bun.serve({
      port, hostname: "127.0.0.1",
      async fetch(request) {
        const path = new URL(request.url).pathname;
        shown.push({ path, authorization: request.headers.get("authorization") });
        if (path === "/api/health") return look();
        const body = await request.text();
        seen.push({ path, body });
        return answer(path, body === "" ? {} : JSON.parse(body) as Record<string, unknown>);
      },
    });
    port = server.port!;
  };
  const down = async () => { await server?.stop(true); };
  /** Takes a request and goes away with it unanswered. */
  const takeAndDie = (took: (body: Record<string, unknown>) => void = () => {}): Answer => (_path, body) => {
    took(body);
    setTimeout(() => void down(), 5);
    return new Promise<Response>(() => {});
  };
  closers.push(down);
  return { seen, shown, up, down, takeAndDie, url: () => `http://127.0.0.1:${port}` };
}

/** `waiting` resolves once a call of this client waits for its Ovis. */
function clientOf(url: string, options: Partial<OvisClientHttpOptions> = {}) {
  const waits: { url: string; waitMs: number }[] = [];
  const { promise: waiting, resolve } = Promise.withResolvers<void>();
  return { waits, waiting, client: createOvisClient({ url, onRestartWait: (wait) => { waits.push(wait); resolve(); }, ...options }) };
}

const caught = async (call: Promise<unknown>): Promise<OvisError> => {
  const error = await call.then(() => new Error("the call was answered"), (reason: unknown) => reason);
  if (!(error instanceof OvisError)) throw error;
  return error;
};
const START = { from: "w1:p1", agent: "claude", key: "k1", label: "l", prompt: "do it" } as const;
const SEND = { from: "w1:p1", to: "w1:p2", target: { machineId: "local", paneId: "w1:p2", binding: "b" }, message: "hi", key: "k1" } as const;

it("asks a read again when Ovis was away, and says so once", async () => {
  const ovis = address();
  ovis.up(() => Response.json({}));
  await ovis.down();
  const { client, waits, waiting } = clientOf(ovis.url());
  const reads = Promise.all([client.tasks.list(), client.jobs.list()]);
  await waiting;
  ovis.up((path) => Response.json(path.startsWith(TASK_PATH) ? { tasks: ["t"] } : { jobs: ["j"] }));
  expect(await reads).toEqual([["t"], ["j"]] as never);
  expect(waits).toEqual([{ url: ovis.url(), waitMs: 30_000 }]);
});

it("asks a read again whose answer was lost, or cut off half-way", async () => {
  const ovis = address();
  ovis.up(ovis.takeAndDie());
  const { client, waits, waiting } = clientOf(ovis.url());
  const lost = client.tasks.read("t1");
  await waiting;
  const cut = Promise.withResolvers<void>();
  ovis.up(() => {
    setTimeout(() => void ovis.down().then(cut.resolve), 30);
    return new Response(new ReadableStream({ start(body) { body.enqueue(new TextEncoder().encode('{"id":')); } }), { headers: { "content-type": "application/json" } });
  });
  await cut.promise;
  ovis.up(() => Response.json({ id: "t1" }));
  expect(await lost).toEqual({ id: "t1" } as never);
  expect(ovis.seen.length).toBe(3);
  expect(waits.length).toBe(1);
});

it("sends a write again under its key, which the host takes once", async () => {
  const ovis = address();
  const tasks = new Map<unknown, unknown>();
  const start = (body: Record<string, unknown>) => {
    if (!tasks.has(body["key"])) tasks.set(body["key"], { id: `task-${tasks.size + 1}` });
    return tasks.get(body["key"]);
  };
  ovis.up(ovis.takeAndDie(start));
  const { client, waiting } = clientOf(ovis.url());
  const task = client.tasks.start(START);
  await waiting;
  ovis.up((_path, body) => Response.json(start(body)));
  expect(await task).toEqual({ id: "task-1" } as never);
  expect(ovis.seen.length).toBe(2);
  expect(ovis.seen[1]).toEqual(ovis.seen[0]!);
});

it("never repeats a write whose key the restart forgets, and names the read that tells its outcome", async () => {
  const ovis = address();
  ovis.up(ovis.takeAndDie());
  const { client, waits } = clientOf(ovis.url());
  const error = await caught(client.sessions.delegate(SEND));
  ovis.up(() => Response.json({ tasks: [] }));
  await client.tasks.list();
  expect(ovis.seen.map(({ path }) => path)).toEqual(["/api/delegations/create", TASK_PATH]);
  expect(waits).toEqual([]);
  expect(toSafeErrorPayload(error)).toEqual({
    kind: "outcome_unknown", code: "network_error", retryable: false,
    message: `The outcome of sessions.delegate is not known: Ovis at ${ovis.url()} went away before it answered. It was not sent again, as it could happen twice. `
      + "sessions.read of the target pane shows the message if it was sent. Ovis forgets this key when it restarts.",
    hint: "Look first. Send it again only when it did not happen.",
  });
});

it("says of a write without a key that a refused connection sent nothing", async () => {
  const ovis = address();
  ovis.up(() => Response.json({}));
  await ovis.down();
  const { client, waits } = clientOf(ovis.url());
  const payload = toSafeErrorPayload(await caught(client.workspaces.create()));
  expect(payload).toEqual({
    kind: "unreachable", code: "upstream_error", retryable: true,
    message: `workspaces.create was not sent: Ovis at ${ovis.url()} did not answer.`,
    hint: "Nothing happened. Send it again once Ovis answers: a read, such as machines.list, waits for it.",
  });
  expect((await caught(client.terminals.get("w1:p1").send("hi"))).message).toStartWith("terminals.send was not sent: ");
  expect(waits).toEqual([]);
});

it("ends the wait, and tells a read, a keyed write that may have been taken and one that was not apart", async () => {
  const ovis = address();
  ovis.up(ovis.takeAndDie());
  const { client } = clientOf(ovis.url(), { restartWaitMs: 600 });
  const began = performance.now();
  const taken = await caught(client.tasks.start(START));
  expect(performance.now() - began).toBeGreaterThan(590);
  expect(performance.now() - began).toBeLessThan(2_000);
  const [read, unsent] = await Promise.all([caught(client.tasks.list()), caught(client.tasks.cancel("a", { by: "w1:p1" }))]);
  expect(toSafeErrorPayload(taken)).toMatchObject({
    kind: "outcome_unknown", code: "network_error",
    message: `The outcome of tasks.start is not known: Ovis at ${ovis.url()} went away before it answered, and gave no answer within 1 s. tasks.list shows the task if it was started.`,
    hint: "Once Ovis answers, send exactly the same call again: the host takes it once.",
  });
  expect(toSafeErrorPayload(read)).toMatchObject({ kind: "unreachable", code: "upstream_error", retryable: true, message: `Ovis at ${ovis.url()} did not answer. It was asked again for 1 s.` });
  expect(unsent.message).toStartWith("tasks.cancel was not sent: ");
});

it("tells the error at once with the wait switched off, under the same codes", async () => {
  const ovis = address();
  ovis.up(() => Response.json({}));
  await ovis.down();
  const { client, waits } = clientOf(ovis.url(), { restartWaitMs: 0 });
  const began = performance.now();
  expect(await caught(client.tasks.list())).toMatchObject({ kind: "unreachable", code: "network_error" });
  expect(await caught(client.tasks.start(START))).toMatchObject({ kind: "outcome_unknown", code: "network_error" });
  expect(performance.now() - began).toBeLessThan(200);
  expect(waits).toEqual([]);
  expect(() => createHttpTransport({ url: ovis.url(), restartWaitMs: -1 })).toThrow("restartWaitMs");
});

it("stops the wait with its caller", async () => {
  const ovis = address();
  ovis.up(ovis.takeAndDie());
  const [reader, writer] = [clientOf(ovis.url()), clientOf(ovis.url())];
  const stop = new AbortController();
  const read = caught(reader.client.tasks.list({ signal: stop.signal }));
  await reader.waiting;
  const write = caught(writer.client.tasks.start({ ...START, signal: stop.signal }));
  await writer.waiting;
  stop.abort();
  expect(await read).toMatchObject({ kind: "timeout", code: "aborted" });
  expect(await write).toMatchObject({ kind: "outcome_unknown", code: "aborted" });
  ovis.up(() => Response.json({ tasks: [] }));
  await writer.client.tasks.list();
  expect(ovis.seen.map(({ path }) => path)).toEqual([TASK_PATH, TASK_PATH]);
});

it.each([
  ["another server's JSON", () => Response.json({ ok: true })],
  ["a web page", () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } })],
])("stops the wait when another program took the port, and sends it nothing (%s)", async (_name, look) => {
  const ovis = address();
  ovis.up(ovis.takeAndDie());
  const { client, waiting } = clientOf(ovis.url());
  const task = caught(client.tasks.start(START));
  await waiting;
  ovis.up(() => Response.json({ id: "someone else's" }), look);
  // well before the 30 s of the wait: the test itself has 5
  expect((await task).message).toBe(`The outcome of tasks.start is not known: Ovis at ${ovis.url()} went away before it answered. tasks.list shows the task if it was started.`);
  expect(ovis.seen.length).toBe(1);
});

it.each([["token", { token: "SENTINEL_TOKEN" }, "Bearer SENTINEL_TOKEN"], ["device token", { deviceToken: "SENTINEL_TOKEN" }, "Device SENTINEL_TOKEN"]])(
  "shows its %s to an Ovis that came back, and to nothing that only took its port", async (_name, credential, header) => {
    const ovis = address();
    ovis.up(() => Response.json({}));
    await ovis.down();
    const { client, waiting } = clientOf(ovis.url(), credential);
    const read = client.tasks.list();
    await waiting;
    ovis.up(() => Response.json({ tasks: ["t"] }));
    expect(await read).toEqual(["t"] as never);
    expect(ovis.shown.map(({ path, authorization }) => [path, authorization])).toEqual([["/api/health", null], [TASK_PATH, header]]);

    const taken = address();
    taken.up(() => Response.json({}));
    await taken.down();
    const other = clientOf(taken.url(), credential);
    const lost = caught(other.client.tasks.list());
    await other.waiting;
    taken.up(() => Response.json({}), () => Response.json({ ok: true }));
    await lost;
    expect(taken.shown).toEqual([{ path: "/api/health", authorization: null }]);
  });

it("looks once more as the wait ends, so that a wait shorter than the first pause is one too", async () => {
  const ovis = address();
  ovis.up(() => Response.json({}));
  await ovis.down();
  const { client, waiting } = clientOf(ovis.url(), { restartWaitMs: 100 });
  const read = client.tasks.list();
  await waiting;
  ovis.up(() => Response.json({ tasks: [] }));
  expect(await read).toEqual([]);
});

it("waits behind a proxy that says nothing listens there, and never on a refusal Ovis wrote", async () => {
  const front = address();
  let away = true, refuses = false;
  front.up(() => away ? new Response("", { status: 502 }) : refuses
    ? Response.json({ error: { code: "task_unavailable", message: "no" } }, { status: 503 }) : Response.json({ tasks: [] }),
  () => away ? new Response("<h1>502 Bad Gateway</h1>", { status: 502 }) : health());
  const { client, waits, waiting } = clientOf(front.url());
  const read = client.tasks.list();
  await waiting;
  away = false;
  expect(await read).toEqual([]);
  const asked = front.seen.length;
  refuses = true;
  expect(await caught(client.tasks.list())).toMatchObject({ kind: "unreachable", code: "task_unavailable" });
  expect(front.seen.length).toBe(asked + 1);
  expect(waits.length).toBe(1);
});

it.each([
  ["as Bun names it", () => Object.assign(new TypeError("EPERM: Was there a typo in the url or port?"), { code: "EPERM" })],
  ["as Node names it", () => new TypeError("fetch failed", { cause: Object.assign(new Error("connect EPERM 127.0.0.1:7317"), { code: "EPERM" }) })],
  ["as Landlock and a Windows firewall do", () => Object.assign(new TypeError("EACCES"), { code: "EACCES" })],
])("tells at once that nothing was sent where the shell may not open connections (%s)", async (_name, error) => {
  let asked = 0;
  const fetchImpl = (() => { asked += 1; return Promise.reject(error()); }) as unknown as typeof fetch;
  const { client, waits } = clientOf("http://127.0.0.1:7317", { fetchImpl });
  const calls = [() => client.tasks.list(), () => client.tasks.start(START), () => client.sessions.delegate(SEND), () => client.workspaces.create()];
  for (const call of calls) {
    expect(toSafeErrorPayload(await caught(call()))).toEqual({
      kind: "forbidden", code: "network_forbidden", retryable: false,
      message: "Nothing was sent to Ovis at http://127.0.0.1:7317: this shell may not open network connections, as in an agent's sandbox.",
      hint: "Ovis may be running all the same. Run this one command again with approval, outside the sandbox.",
    });
  }
  expect([asked, waits]).toEqual([calls.length, []]);
});

it("never says of a write an Ovis may have taken that nothing was sent", async () => {
  const errors = ["ECONNRESET", "EPERM"];
  const fetchImpl = ((url: string) => String(url).includes("/api/health") ? Promise.resolve(health())
    : Promise.reject(Object.assign(new TypeError("lost"), { code: errors.shift() }))) as unknown as typeof fetch;
  const { client } = clientOf("http://127.0.0.1:7317", { fetchImpl });
  const error = await caught(client.tasks.start(START));
  expect(error).toMatchObject({ kind: "outcome_unknown", code: "network_error" });
  expect(error.message).toStartWith("The outcome of tasks.start is not known: ");
  expect(errors).toEqual([]);
});

it("knows of every tool that writes whether it may be sent again", () => {
  const writes = OVIS_SDK_SURFACE.filter((tool) => tool.access === "write").map((tool) => tool.name)
    // typed over the session socket, which is never opened a second time (submitOverWebSocket)
    .filter((name) => name !== "sessions.send");
  expect(writes.filter((name) => !Object.hasOwn(SDK_CALLS, name))).toEqual([]);
  const calls: Record<string, { repeat: string; look: string }> = SDK_CALLS;
  expect(writes.filter((name) => calls[name]!.repeat === "read")).toEqual([]);
  expect(Object.entries(calls).filter(([, call]) => call.repeat === "keyed").map(([name]) => name))
    .toEqual(["jobs.start", "tasks.assign", "tasks.report", "tasks.start"]);
  expect(Object.entries(calls).filter(([, call]) => call.repeat !== "read" && call.look === "")).toEqual([]);
});

import { afterEach, describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PiBridgeModelState } from "../../../packages/protocol/pi-ask-bridge.ts";
import type { PiForegroundBridge } from "../agents/pi/pi.ts";
import { lockWindowsOwnerOnlyAcl } from "../platform/windows-private-acl.ts";
import { ModelChangeFailed, ModelChangeUnconfirmed } from "../agents/common/model-control.ts";
import { piModelControl } from "./pi-model.ts";

const roots: string[] = [];
const servers: { stop(force?: boolean): unknown }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const STATE: PiBridgeModelState = {
  version: 2,
  pid: 840,
  models: [
    { id: "anthropic/claude-sonnet", label: "Claude Sonnet", levels: ["off", "low", "high"] },
    { id: "ollama/org/qwen:7b", label: "org/qwen:7b", levels: ["off"] },
  ],
  current: "anthropic/claude-sonnet",
  thinkingLevel: "low",
};

/** The extension's socket, answering `/v2/model` as `answer` says; every request it got is kept. */
function bridge(answer: (request: Request, body: unknown) => Response | Promise<Response>) {
  const root = mkdtempSync(join(tmpdir(), "pim-"));
  roots.push(root);
  const socket = join(root, "840.sock");
  const requests: unknown[] = [];
  const handle = async (request: Request) => {
    const body = request.method === "POST" ? await request.json() : null;
    requests.push(request.method === "POST" ? body : request.method);
    return new URL(request.url).pathname === "/v2/model" ? await answer(request, body) : Response.json({ ok: false, error: "not_found" }, { status: 404 });
  };
  if (process.platform === "win32") {
    lockWindowsOwnerOnlyAcl(root, "directory");
    const token = randomBytes(32).toString("hex");
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => request.headers.get("authorization") === `Bearer ${token}`
        ? handle(request)
        : Response.json({ ok: false, error: "unauthorized" }, { status: 401 }),
    });
    writeFileSync(socket, `${JSON.stringify({ version: 1, pid: 840, port: server.port, token })}\n`);
    servers.push(server);
  } else {
    servers.push(Bun.serve({ unix: socket, fetch: handle }));
  }
  return { socket, requests };
}

/** The pane's foreground pi as pi.ts finds it, `foreground` saying whether it still is. */
function target(socket: string, foreground: () => boolean = () => true): () => Promise<PiForegroundBridge | null> {
  return async () => ({ pid: 840, socket, still: async () => foreground() });
}

/** An extension that reads STATE and answers each change with `reply`. */
const changing = (reply: () => unknown) => bridge((request) => Response.json(request.method === "GET" ? STATE : reply()));

/** A control that read the choices, as the pane model API does before a change. */
async function read(control: ReturnType<typeof piModelControl>): Promise<ReturnType<typeof piModelControl>> {
  expect(await control.read()).not.toBeNull();
  return control;
}

const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error);

/** A pane of its own for each control: the driver remembers which pi each pane's lists came from. */
let panes = 0;
const pane = () => `pane-${++panes}`;

describe("pi model control", () => {
  it("reads pi's offered models and the levels of its current one, as pi named them", async () => {
    const { socket } = bridge(() => Response.json(STATE));

    expect(await piModelControl(pane(), target(socket)).read()).toEqual({
      via: "pi",
      models: [{ id: "anthropic/claude-sonnet", label: "Claude Sonnet" }, { id: "ollama/org/qwen:7b", label: "org/qwen:7b" }],
      efforts: [{ id: "off", label: "off" }, { id: "low", label: "low" }, { id: "high", label: "high" }],
      current: { model: "anthropic/claude-sonnet", effort: "low" },
    });
  });

  it("offers a lone model's levels, and nothing when pi offers nothing to choose", async () => {
    let state: PiBridgeModelState = { ...STATE, models: [STATE.models[0]!] };
    const { socket } = bridge(() => Response.json(state));
    expect(await piModelControl(pane(), target(socket)).read()).toMatchObject({ models: [{ id: "anthropic/claude-sonnet" }], efforts: [{ id: "off" }, { id: "low" }, { id: "high" }] });
    state = { ...STATE, models: [STATE.models[1]!], current: "ollama/org/qwen:7b", thinkingLevel: "off" };
    expect(await piModelControl(pane(), target(socket)).read()).toBeNull();
  });

  it("offers the one available model when pi runs another model outside its new scope", async () => {
    const { socket } = bridge(() => Response.json({ ...STATE, models: [STATE.models[1]!] }));
    const state = await piModelControl(pane(), target(socket)).read();
    expect(state?.models.map((model) => model.id)).toEqual(["ollama/org/qwen:7b"]);
    expect(state?.current.model).toBe("anthropic/claude-sonnet");
  });

  it("has no control without a bridge, with one from before the model routes, or one answering for another pi", async () => {
    expect(await piModelControl(pane(), async () => null).read()).toBeNull();
    const older = bridge(() => Response.json({ ok: false, error: "not_found" }, { status: 404 }));
    expect(await piModelControl(pane(), target(older.socket)).read()).toBeNull();
    const versionOne = bridge(() => Response.json({ ...STATE, version: 1 }));
    expect(await piModelControl(pane(), target(versionOne.socket)).read()).toBeNull();
    const other = bridge(() => Response.json({ ...STATE, pid: 841 }));
    expect(await piModelControl(pane(), target(other.socket)).read()).toBeNull();
    const huge = bridge(() => new Response(JSON.stringify({ ...STATE, padding: "x".repeat(300 * 1024) })));
    expect(await piModelControl(pane(), target(huge.socket)).read()).toBeNull();
  });

  it("drops a read once the pi that answered left the front of the pane", async () => {
    const { socket } = bridge(() => Response.json(STATE));
    expect(await piModelControl(pane(), target(socket, () => false)).read()).toBeNull();
  });

  it("sends a change with the pid it found, and returns once pi applied it", async () => {
    const { socket, requests } = changing(() => ({ version: 2, pid: 840, ok: true, state: STATE }));
    const control = await read(piModelControl(pane(), target(socket)));

    await control.change({ model: "ollama/org/qwen:7b" });
    await control.change({ effort: "high" });

    expect(requests).toEqual(["GET", { pid: 840, model: "ollama/org/qwen:7b" }, { pid: 840, effort: "high" }]);
  });

  it("reports what pi runs after a change that leaves nothing more to choose", async () => {
    // the scope holds one model without reasoning, and pi runs another until the change
    const scoped = STATE.models[1]!;
    let state: PiBridgeModelState = { ...STATE, models: [scoped, STATE.models[0]!] };
    const { socket } = bridge((request) => {
      if (request.method === "POST") state = { ...STATE, models: [scoped], current: scoped.id, thinkingLevel: "off" };
      return Response.json(request.method === "GET" ? state : { version: 2, pid: 840, ok: true, state });
    });
    const control = await read(piModelControl(pane(), target(socket)));

    await control.change({ model: scoped.id });

    expect(await control.read()).toEqual({ via: "pi", models: [{ id: scoped.id, label: scoped.label }], efforts: [], current: { model: scoped.id, effort: "off" } });
    // with nothing to choose, the pill is display-only again
    expect(await control.read()).toBeNull();
  });

  it("leaves a change pi has not answered in time to the read after it", async () => {
    // pi set the model, and still awaits another extension's model_select hook before it answers
    const hook = Promise.withResolvers<void>();
    let state = STATE;
    const { socket } = bridge(async (request) => {
      if (request.method === "GET") return Response.json(state);
      state = { ...STATE, current: "ollama/org/qwen:7b" };
      await hook.promise;
      return Response.json({ version: 2, pid: 840, ok: true, state });
    });
    const control = await read(piModelControl(pane(), target(socket), 50));

    await control.change({ model: "ollama/org/qwen:7b" });

    expect((await control.read())?.current).toEqual({ model: "ollama/org/qwen:7b", effort: "low" });
    hook.resolve();
  });

  it("words each refusal pi gives, and never reports a refused change as applied", async () => {
    let error = "no_login";
    const { socket } = changing(() => ({ version: 2, pid: 840, ok: false, error, message: "the provider config at /home/me/.pi/agent/auth.json" }));
    const control = await read(piModelControl(pane(), target(socket)));

    expect(await failure(control.change({ model: "anthropic/claude-sonnet" })))
      .toEqual(new ModelChangeFailed("pi has no login for this model's provider: sign in with /login in its terminal"));
    for (const [code, words] of [
      ["not_offered", "pi no longer offers this model"],
      ["unknown_model", "pi does not know this model"],
      ["unsupported_effort", "pi's current model does not offer this thinking level"],
      ["something_new", "pi refused the change"],
    ]) {
      error = code!;
      expect(await failure(control.change({ effort: "max" }))).toEqual(new ModelChangeFailed(words!));
    }
  });

  it("writes nothing when the pane's pi is gone or replaced right before the change", async () => {
    const { socket, requests } = changing(() => ({ version: 2, pid: 840, ok: true, state: STATE }));
    let present = true;
    let foreground = true;
    const control = await read(piModelControl(pane(), async () => present ? { pid: 840, socket, still: async () => foreground } : null));

    present = false;
    expect(await failure(control.change({ effort: "high" }))).toBeInstanceOf(ModelChangeFailed);
    present = true;
    foreground = false;
    expect(await failure(control.change({ effort: "high" }))).toBeInstanceOf(ModelChangeFailed);
    expect(requests).toEqual(["GET"]);
  });

  it("changes only the pi whose choices it read, never one that took its place in the pane", async () => {
    const first = bridge(() => Response.json(STATE));
    const second = bridge(() => Response.json({ ...STATE, pid: 841 }));
    let front: PiForegroundBridge = { pid: 840, socket: first.socket, still: async () => true };
    const control = piModelControl(pane(), async () => front);

    expect(await control.read()).not.toBeNull();
    // pi 840 quit and pi 841 now runs in front of the pane, with its own socket
    front = { pid: 841, socket: second.socket, still: async () => true };
    expect(await failure(control.change({ effort: "high" }))).toEqual(new ModelChangeFailed("pi is no longer the one program in this pane"));
    expect(await control.read()).toBeNull();
    expect(second.requests).toEqual([]);
  });

  it("never changes a pi that took the place of the one whose lists the pane showed, though each request has its own control", async () => {
    const first = changing(() => ({ version: 2, pid: 840, ok: true, state: STATE }));
    const second = bridge((request) => Response.json(request.method === "GET" ? { ...STATE, pid: 841 } : { version: 2, pid: 841, ok: true, state: { ...STATE, pid: 841 } }));
    const id = pane();
    expect(await piModelControl(id, target(first.socket)).read()).not.toBeNull();

    // pi 840 quit and pi 841 now runs in front of the pane; the pick from 840's lists comes as a request of its own
    const replaced = async () => ({ pid: 841, socket: second.socket, still: async () => true });
    for (const attempt of [1, 2]) {
      const stale = await read(piModelControl(id, replaced));
      expect(await failure(stale.change({ effort: "high" }))).toEqual(new ModelChangeFailed("Another pi runs in this pane now: pick again from its list"));
      expect(second.requests).toHaveLength(attempt);
    }

    // once the pane read 841's lists, a pick from them goes to 841
    expect(await piModelControl(id, replaced).read()).not.toBeNull();
    await (await read(piModelControl(id, replaced))).change({ effort: "high" });
    expect(second.requests).toEqual(["GET", "GET", "GET", "GET", { pid: 841, effort: "high" }]);
  });

  it("changes nothing it has not read first", async () => {
    const { socket, requests } = changing(() => ({ version: 2, pid: 840, ok: true, state: STATE }));
    expect(await failure(piModelControl(pane(), target(socket)).change({ effort: "high" }))).toBeInstanceOf(ModelChangeFailed);
    expect(requests).toEqual([]);
  });

  it("keeps every model pi offers, the current one and its levels too, however many there are", async () => {
    const models = Array.from({ length: 600 }, (_, n) => ({ id: `p/m${n}`, label: `M ${n}`, levels: ["off"] }));
    models.push({ id: "p/last", label: "Last", levels: ["off", "high"] });
    const { socket } = bridge(() => Response.json({ ...STATE, models, current: "p/last", thinkingLevel: "high" }));

    const read = (await piModelControl(pane(), target(socket)).read())!;

    expect(read.models).toHaveLength(601);
    expect(read.efforts.map((effort) => effort.id)).toEqual(["off", "high"]);
    expect(read.current).toEqual({ model: "p/last", effort: "high" });
  });

  it("fails a change no pi answers for", async () => {
    const wrongPid = changing(() => ({ version: 2, pid: 841, ok: true, state: STATE }));
    expect(await failure((await read(piModelControl(pane(), target(wrongPid.socket)))).change({ effort: "high" })))
      .toEqual(new ModelChangeUnconfirmed("pi did not answer the change; check its terminal"));
    // the line broke after the change went: it may have reached pi
    const arrived = Promise.withResolvers<void>();
    const silent = bridge((request) => {
      if (request.method === "GET") return Response.json(STATE);
      arrived.resolve();
      return new Promise<Response>(() => {});
    });
    const control = await read(piModelControl(pane(), target(silent.socket)));
    const changed = failure(control.change({ effort: "high" }));
    await arrived.promise;
    servers.splice(0).forEach((server) => server.stop(true));
    expect(await changed).toEqual(new ModelChangeUnconfirmed("pi did not answer the change; check its terminal"));
  });

  it("sends nothing to an extension that stopped listening, and asks its gate for nothing", async () => {
    const gone = changing(() => ({ version: 2, pid: 840, ok: true, state: STATE }));
    let asked = 0;
    const control = await read(piModelControl(pane(), target(gone.socket), undefined, () => { asked++; return true; }));
    servers.splice(0).forEach((server) => server.stop(true));
    expect(await failure(control.change({ effort: "high" })))
      .toEqual(new ModelChangeFailed("pi's extension could not be reached; nothing was sent"));
    expect(asked).toBe(0);
  });
});

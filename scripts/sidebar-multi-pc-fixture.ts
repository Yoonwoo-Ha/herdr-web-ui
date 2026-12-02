import { Buffer } from "node:buffer";
import type { Page, WebSocketRoute } from "playwright-core";
import type { Machine } from "../shared/machines.ts";
import type { ServerMessage, SessionSnapshot } from "../shared/protocol.ts";
import { exportPublicKey, generateKeyPair, openDaemonSecureChannel, type Transport } from "../shared/relay-e2ee.ts";
import { deriveServerId } from "../shared/relay-server-proof.ts";
import type { AccountSession, SignInKey } from "../src/lib/account/store.ts";

const ACCOUNT = "https://account.test";
const RELAY = "wss://relay.test";
const seedPath = "/__sidebar_seed";

export const onlinePcs = [
  { name: "Windows PC", workspaces: ["desktop-app", "windows-build"] },
  { name: "Workstation", workspaces: ["ovis-server", "relay-service", "docs", "release"] },
] as const;
export const offlinePcs = ["cursor 0105", "cursor 6041"] as const;

const pcs = [...onlinePcs, ...offlinePcs.map((name) => ({ name, workspaces: [] }))].map(({ name, workspaces }) => {
  const keys = generateKeyPair();
  return {
    keys, name, workspaces, relay: RELAY,
    server_id: deriveServerId(keys.publicKey),
    server_public_key: exportPublicKey(keys.publicKey),
  };
});

export const desktopBridge = `<script>window.ovisAccount = {
  service: ${JSON.stringify(ACCOUNT)}, providers: ["github"],
  async start() { throw new Error("The sidebar fixture is already signed in"); },
  async open() { throw new Error("The sidebar fixture must not open sign-in"); },
};</script>`;

function probe(socket: WebSocketRoute): void {
  const id = new URL(socket.url()).searchParams.get("server_id");
  const pc = pcs.find((candidate) => candidate.server_id === id);
  if (pc === undefined) { void socket.close({ code: 4000, reason: "Unknown fixture PC" }); return; }
  socket.send(JSON.stringify({ type: "assigned" }));
  if (pc.workspaces.length === 0) {
    // The relay assigned a connection, but the PC never answers its hello.
    socket.onMessage(() => { void socket.close({ code: 4000, reason: "PC offline" }); });
    return;
  }
  const transport: Transport = {
    send: (data) => socket.send(typeof data === "string" ? data : Buffer.from(data)),
    close: (code, reason) => { void socket.close({ code, reason }); },
    onmessage: null, onclose: null, onerror: null,
  };
  socket.onMessage((data) => transport.onmessage?.({
    data: typeof data === "string" ? data : Uint8Array.from(data).buffer,
    isBinary: typeof data !== "string",
  }));
  socket.onClose((code, reason) => transport.onclose?.(code ?? 4000, reason ?? ""));
  void openDaemonSecureChannel(transport, { daemonKeyPair: pc.keys }).catch(() => {
    void socket.close({ code: 4002, reason: "Fixture handshake failed" });
  });
}

export async function seedDesktopAccount(page: Page, origin: string): Promise<void> {
  const session = {
    service: ACCOUNT, provider: "github", account: "sidebar-fixture", sign_in_id: "fixture-sign-in",
    access_token: "fixture-access", refresh_token: "fixture-refresh", expires_at: Date.now() + 3_600_000,
  } satisfies AccountSession;
  const now = new Date().toISOString();
  const directory = pcs.map((pc) => ({
    server_id: pc.server_id, label: pc.name, relay: pc.relay, public_key: Buffer.from(pc.keys.publicKey).toString("hex"),
    added_at: now, last_seen_at: now, new_until: null,
  }));
  await page.route((url) => url.origin !== origin, (route) => route.abort());
  await page.route(`${ACCOUNT}/v1/pcs**`, (route) => {
    const headers = { "access-control-allow-origin": origin, "access-control-allow-headers": "authorization", "access-control-allow-methods": "GET, OPTIONS" };
    return route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers })
      : route.fulfill({ headers, json: { pcs: directory } });
  });
  await page.routeWebSocket(`${RELAY}/v1/ws?**`, probe);
  // Seed real IndexedDB before the app starts. No user profile or account service is involved.
  await page.route(`${origin}${seedPath}`, (route) => route.fulfill({ contentType: "text/html", body: "<title>Sidebar account fixture</title>" }));
  await page.goto(`${origin}${seedPath}`);
  await page.evaluate(async (session) => {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
    const public_spki = btoa(String.fromCharCode(...spki)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const signIn = { account: session.account, sign_in_id: session.sign_in_id, key: { private_key: pair.privateKey, public_spki }, no: 1 } satisfies SignInKey;
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("ovis-account", 1);
      open.onupgradeneeded = () => { open.result.createObjectStore("account"); };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("account", "readwrite");
        tx.objectStore("account").put(signIn, "signin_key");
        tx.objectStore("account").put(session, "session");
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
    localStorage.setItem("ovis:settings", JSON.stringify({
      language: "en", theme: "light", density: "compact", defaultView: "chat",
      sidebarBackgroundWorkspaces: false,
    }));
    localStorage.setItem("ovis:sidebar-split", "560");
  }, session);
}

type Pc = Omit<(typeof pcs)[number], "keys">;
type AccountMachine = Machine & { readonly own_window_drives: true };

/** Serialized into the demo immediately after its transport. Do not close over Bun-side values. */
function extendTransport(directory: readonly Pc[]): void {
  const demoFetch = window.fetch.bind(window);
  const DemoEvents = window.EventSource;
  const DemoSocket = window.WebSocket;
  const opened = new Map<string, AccountMachine>();
  const challenges = new Map<string, { pc: AccountMachine; publicKey: string; nonce: Uint8Array<ArrayBuffer> }>();
  const listeners = new Set<(payload: unknown) => void>();
  const encoder = new TextEncoder();
  let signs: ReadableStreamDefaultController<Uint8Array> | null = null;
  const sendSign = (line: unknown) => signs?.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
  const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const bytesOf = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });

  function sized(snapshot: SessionSnapshot, size: number): SessionSnapshot {
    // Keep the scene to independent spaces: the public demo nests several under one checkout.
    const workspaces = snapshot.workspaces.slice(0, size).map(({ worktree: _worktree, ...workspace }) => workspace);
    const ids = new Set(workspaces.map((workspace) => workspace.workspace_id));
    const panes = snapshot.panes.filter((pane) => ids.has(pane.workspace_id));
    return {
      ...snapshot, workspaces, panes,
      tabs: snapshot.tabs.filter((tab) => ids.has(tab.workspace_id)),
      layouts: snapshot.layouts.filter((layout) => ids.has(layout.workspace_id)),
      agents: snapshot.agents.filter((agent) => panes.some((pane) => pane.pane_id === agent.pane_id)),
    };
  }

  function remoteSnapshot(snapshot: SessionSnapshot, pc: Pc): SessionSnapshot {
    const shell = snapshot.panes.find((pane) => pane.agent == null);
    if (shell === undefined) throw new Error("The demo needs one plain shell as a remote pane template");
    const clipped = sized(snapshot, pc.workspaces.length);
    return {
      ...clipped, herdr_lifetime: `demo-${pc.server_id}`, agents: [],
      workspaces: clipped.workspaces.map((workspace, index) => ({
        ...workspace, label: pc.workspaces[index] ?? workspace.label, agent_status: "unknown",
      })),
      panes: clipped.panes.map((pane) => ({
        ...shell, pane_id: pane.pane_id, workspace_id: pane.workspace_id, tab_id: pane.tab_id,
        terminal_id: pane.terminal_id, focused: pane.focused, label: null, cwd: null,
        terminal_title: "", terminal_title_stripped: "",
      })),
      tabs: clipped.tabs.map((tab) => ({ ...tab, agent_status: "unknown" })),
    };
  }

  const roster = (machines: readonly Machine[]) => [
    ...machines.map((machine) => machine.id === "local" ? {
      ...machine, name: "This PC", snapshot: machine.snapshot === null ? null : sized(machine.snapshot, 3),
    } : machine),
    ...opened.values(),
  ];
  const localRoster = async (): Promise<{ machines: Machine[] }> => (await demoFetch("/api/machines")).json();

  Reflect.set(window, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin !== location.origin) return demoFetch(input, init);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const body = () => init?.body === undefined && input instanceof Request ? input.json() : JSON.parse(String(init?.body));
    if (url.pathname === "/api/machines/relay/account/signs" && method === "GET") {
      signs?.close();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) { signs = controller; sendSign({ ready: true }); },
      });
      const current = signs;
      const close = () => { if (signs === current) { signs = null; current?.close(); } };
      (init?.signal ?? (input instanceof Request ? input.signal : null))?.addEventListener("abort", close, { once: true });
      return new Response(stream, { headers: { "content-type": "application/x-ndjson" } });
    }
    if (url.pathname === "/api/machines/relay/account/open" && method === "POST") {
      const asked: { pc?: { server_id?: string; server_public_key?: string }; public_key?: string } = await body();
      const pc = directory.find((candidate) => candidate.server_id === asked.pc?.server_id && candidate.server_public_key === asked.pc.server_public_key);
      if (pc === undefined || pc.workspaces.length === 0 || !asked.public_key || signs === null) return json({ code: "bad_fixture_open" }, 400);
      const existing = opened.get(pc.server_id) ?? [...challenges.values()].find(({ pc: waiting }) => waiting.id === pc.server_id)?.pc;
      if (existing) return json({ machine: existing });
      const { snapshot }: { snapshot: SessionSnapshot } = await (await demoFetch("/api/session")).json();
      const machine: AccountMachine = {
        id: pc.server_id, name: pc.name, relay: { server_id: pc.server_id, relay: pc.relay },
        kind: "relay", state: "connecting", enabled: true, error: null,
        snapshot: remoteSnapshot(snapshot, pc), view_only: true, own_window_drives: true,
      };
      const id = crypto.randomUUID(), nonce = crypto.getRandomValues(new Uint8Array(32));
      challenges.set(id, { pc: machine, publicKey: asked.public_key, nonce });
      sendSign({ id, server_id: pc.server_id, nonce: b64url(nonce) });
      return json({ machine });
    }
    if (url.pathname === "/api/machines/relay/account/sign" && method === "POST") {
      const { id, signature }: { id: string; signature: string } = await body();
      const challenge = challenges.get(id);
      if (challenge === undefined) return json({ code: "unknown_challenge" }, 404);
      const key = await crypto.subtle.importKey("spki", bytesOf(challenge.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      const domain = encoder.encode("ovis-relay-auth/1"), server = encoder.encode(challenge.pc.id);
      const data = new Uint8Array([...domain, ...challenge.nonce, ...server]);
      if (!await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, bytesOf(signature), data)) return json({ code: "bad_fixture_signature" }, 400);
      challenges.delete(id);
      opened.set(challenge.pc.id, { ...challenge.pc, state: "connected", route: "relay" });
      const { machines } = await localRoster();
      for (const tell of listeners) tell({ type: "machines", machines: roster(machines) });
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/machines" && method === "GET" && !url.searchParams.has("verify_source_boot")) {
      const { machines } = await localRoster();
      return json({ machines: roster(machines) });
    }
    if (url.pathname === "/api/session" || url.pathname === "/api/health") {
      const response = await demoFetch(input, init);
      if (!response.ok) return response;
      const data = await response.json();
      return url.pathname === "/api/session" ? json({ ...data, snapshot: sized(data.snapshot, 3) })
        : json({ ...data, auth: { ...data.auth, via: "local", role: "drive", own_window: true } });
    }
    const remote = /^\/api\/machines\/([^/]+)\/(.+)$/.exec(url.pathname);
    const machine = opened.get(remote?.[1] ?? "");
    if (machine && remote?.[2] === "session" && method === "GET") return json({ snapshot: machine.snapshot });
    if (machine && remote?.[2] === "pane/focus" && method === "POST") return json({ ok: true });
    return demoFetch(input, init);
  });

  class RosterEvents extends EventTarget {
    readonly inner: EventSource;
    readonly tell = (payload: unknown) => {
      const event = new MessageEvent("message", { data: JSON.stringify(payload) });
      this.onmessage?.(event);
      this.dispatchEvent(event);
    };
    onmessage: ((e: MessageEvent) => void) | null = null;
    onopen: ((e: Event) => void) | null = null;
    onerror: ((e: Event) => void) | null = null;
    constructor(url: string | URL, init?: EventSourceInit) {
      super();
      this.inner = new DemoEvents(url, init);
      listeners.add(this.tell);
      this.inner.onmessage = (event) => {
        const payload = JSON.parse(event.data);
        this.tell(payload.type === "machines" ? { ...payload, machines: roster(payload.machines) } : payload);
      };
      this.inner.onopen = (event) => this.onopen?.(event);
      this.inner.onerror = (event) => this.onerror?.(event);
    }
    get readyState() { return this.inner.readyState; }
    close() { listeners.delete(this.tell); this.inner.close(); }
  }
  Reflect.set(window, "EventSource", function (url: string | URL, init?: EventSourceInit) {
    return new URL(url, location.href).pathname === "/api/machines/events" ? new RosterEvents(url, init) : new DemoEvents(url, init);
  });

  const socket = function (url: string | URL, protocols?: string | string[]) {
    const connection = new DemoSocket(url, protocols);
    const target = new URL(url, location.href);
    if (target.pathname !== "/ws") return connection;
    const push: (frame: ServerMessage) => void = Reflect.get(connection, "push").bind(connection);
    Reflect.set(connection, "push", (frame: ServerMessage) => {
      if (frame.type !== "snapshot") return push(frame);
      const remote = opened.get(target.searchParams.get("machine_id") ?? "")?.snapshot;
      push({ ...frame, snapshot: remote ?? sized(frame.snapshot, 3) });
    });
    return connection;
  };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"] as const) Object.defineProperty(socket, name, { value: DemoSocket[name] });
  Reflect.set(window, "WebSocket", socket);
}

export const desktopTransport = `<script>(${extendTransport.toString()})(${JSON.stringify(pcs.map(({ keys: _keys, ...pc }) => pc))});</script>`;

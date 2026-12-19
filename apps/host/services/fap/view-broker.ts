import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { FAP_WHOLE_THREAD, HC_REFERENCE_PROVIDER } from "../../../../packages/protocol/fap-terminal.ts";
import { VIEW_LEASE_MS, VIEW_LIMIT, type WorkerViews } from "../../../../packages/protocol/fap-views.ts";
import type { NativeTask } from "../../../../packages/protocol/native-task.ts";
import { isJsonObject, jsonResponse } from "../../platform/http.ts";

type Browser = { panelId: string; controlId: string; paneId: string };
type Lookup = {
  browser(terminalId: string): Browser | null;
  tasks(): readonly NativeTask[];
};

interface Peer {
  seen: number;
  offer: string;
  answer?: string;
}

interface Share {
  id: string;
  publisher: string;
  seen: number;
  preview: boolean;
  frame?: string;
  peers: Map<string, Peer>;
}

const key = (host: string, thread: string) => JSON.stringify([host, thread]);
const nowMs = () => Date.now();
const sdp = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 32_768 && value.startsWith("v=0") &&
  value.match(/^m=/gm)?.length === 1 && /^m=video /m.test(value);
const id = (value: unknown): value is string => typeof value === "string" && FAP_WHOLE_THREAD.test(value);

/** A viewer offers receive-only video. The source answers after a local screen-picker gesture.
 * An explicit alternative for networks without peer connectivity holds one JPEG in memory.
 * The driver socket never carries frames, connection offers or input. */
export class ViewBroker {
  private readonly shares = new Map<string, Share>();
  private closeSocket?: () => void;
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly lookup: Lookup, private readonly now = nowMs) {}

  private sweep() {
    const cutoff = this.now() - VIEW_LEASE_MS;
    for (const [name, share] of this.shares) {
      if (share.seen <= cutoff) this.shares.delete(name);
      else for (const [peer, value] of share.peers) if (value.seen <= cutoff) share.peers.delete(peer);
    }
  }

  report(host: string, thread: string): NativeTask | undefined {
    const rows = this.lookup.tasks().filter(t => t.backend === "fap" && t.hostId === host && t.threadId === thread && t.report);
    return rows.length === 1 ? rows[0] : undefined;
  }

  refs(host: string, thread: string, terminal?: { terminal_id: string; instance_id: string }): WorkerViews {
    const browser = terminal && this.lookup.browser(terminal.terminal_id);
    const desktop = this.desktop(host, thread);
    const task = this.report(host, thread);
    return {
      ...(browser && terminal && { browser_ref: { provider: "ovis", panel_id: browser.panelId,
        instance_id: terminal.instance_id, control_id: browser.controlId } }),
      ...(desktop && { desktop_ref: desktop }),
      ...(task && { artifact_ref: { provider: "ovis", task_id: task.id } }),
    };
  }

  drop(host: string, thread: string) { this.shares.delete(key(host, thread)); }

  desktop(host: string, thread: string): WorkerViews["desktop_ref"] {
    this.sweep();
    const share = this.shares.get(key(host, thread));
    return share && { provider: "ovis", share_id: share.id };
  }

  preview(host: string, thread: string) {
    this.sweep();
    return this.shares.get(key(host, thread))?.preview === true;
  }

  signal(host: string, thread: string, body: Record<string, unknown>, local: boolean): object | null {
    this.sweep();
    const { action, shareId, publisher, peer } = body;
    const name = key(host, thread);
    const share = this.shares.get(name);
    if (action === "publish") {
      if (!local || share || this.shares.size >= VIEW_LIMIT) return null;
      const next: Share = { id: crypto.randomUUID(), publisher: crypto.randomUUID(), seen: this.now(), preview: body.preview === true, peers: new Map() };
      this.shares.set(name, next);
      return { shareId: next.id, publisher: next.publisher };
    }
    if (!share || share.id !== shareId) return null;
    if (share.preview) {
      if (action === "preview") return { frame: share.frame ?? null };
      if (!local || publisher !== share.publisher) return null;
      if (action === "stop") { this.shares.delete(name); return {}; }
      if (action !== "picture" || typeof body.frame !== "string" || body.frame.length > 192_000 ||
        !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+=*$/.test(body.frame)) return null;
      share.frame = body.frame;
      share.seen = this.now();
      return {};
    }
    if (action === "offer") {
      if (!sdp(body.sdp) || share.peers.size >= VIEW_LIMIT) return null;
      const ticket = crypto.randomUUID();
      share.peers.set(ticket, { seen: this.now(), offer: body.sdp });
      return { peer: ticket };
    }
    if (action === "receive" || action === "leave") {
      const viewer = id(peer) && share.peers.get(peer);
      if (!viewer) return null;
      if (action === "leave") { share.peers.delete(peer); return {}; }
      viewer.seen = this.now();
      return { sdp: viewer.answer };
    }
    if (!local || publisher !== share.publisher) return null;
    if (action === "stop") { this.shares.delete(name); return {}; }
    if (action === "answer") {
      const viewer = id(peer) && share.peers.get(peer);
      if (!viewer || viewer.answer || !sdp(body.sdp)) return null;
      viewer.answer = body.sdp;
      return {};
    }
    if (action !== "heartbeat") return null;
    share.seen = this.now();
    return { peers: [...share.peers].map(([ticket, p]) => ({ peer: ticket, ...(!p.answer && { sdp: p.offer }) })) };
  }

  /** A private Unix socket for the local driver. No frames, grants, task contents or signaling data. */
  listen(unix: string) {
    const dir = dirname(unix);
    const stat = lstatSync(dir);
    if (!isAbsolute(unix) || realpathSync(dir) !== dir || !stat.isDirectory() || stat.uid !== process.getuid?.()
      || (stat.mode & 0o077) !== 0 || lstatSync(unix, { throwIfNoEntry: false })) throw new Error("Choose a new socket in a private directory");
    const server = Bun.serve({
      unix, maxRequestBodySize: 2048,
      fetch: async request => {
        if (request.method !== "POST" || new URL(request.url).pathname !== "/refs") return new Response(null, { status: 404 });
        const data: unknown = await request.json().catch(() => null);
        if (!isJsonObject(data) || !id(data.thread) || !id(data.hostId)) return jsonResponse({});
        const item = data.terminal;
        const terminal = isJsonObject(item) && typeof item.terminal_id === "string" && id(item.instance_id) && item.provider === HC_REFERENCE_PROVIDER
          ? { terminal_id: item.terminal_id, instance_id: item.instance_id } : undefined;
        return jsonResponse(this.refs(data.hostId, data.thread, terminal));
      },
    });
    this.closeSocket = () => { void server.stop(true); };
    this.timer = setInterval(() => this.sweep(), VIEW_LEASE_MS);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.shares.clear();
    this.closeSocket?.();
  }
}

export function startViewBroker(lookup: Lookup): ViewBroker | undefined {
  const socket = process.env["OVIS_FAP_VIEW_SOCKET"];
  if (!socket || process.platform === "win32") return undefined;
  try {
    const broker = new ViewBroker(lookup);
    broker.listen(socket);
    return broker;
  } catch {
    console.warn("Worker views disabled. Check the private view socket directory.");
    return undefined;
  }
}

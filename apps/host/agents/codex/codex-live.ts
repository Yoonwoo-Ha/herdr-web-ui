import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { socketHandler } from "../../platform/socket-handler.ts";
import { previewPrefix } from "../common/conversation-delta.ts";
import { controlSocketTarget } from "./codex-daemon.ts";
import { rolloutInsideStore } from "./codex-rollout-paths.ts";

interface Target {
  home: string;
  path: string;
  threadId: string;
  turnId: string;
}

type Json = Record<string, unknown>;
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const SETUP_MS = 4000;
const MAX_FRAME = 2 * 1024 * 1024;
const MAX_ITEMS = 512;
const MAX_SETUP_EVENTS = 128;
const MAX_SETUP_CHARS = 256 * 1024;

type Request = "initialize" | "thread/loaded/list" | "thread/read" | "thread/resume";
type Notice = { method: string; params: Json };

function activeThreadPath(result: unknown, id: string): string {
  const thread = object(result) ? result.thread : null;
  if (!object(thread) || thread.id !== id || !object(thread.status) || thread.status.type !== "active"
    || typeof thread.path !== "string" || !isAbsolute(thread.path)) throw new Error("Codex thread is not active");
  return thread.path;
}

/**
 * Watch the reply of a caller-verified live turn. The callback supplies a bounded, replaceable prefix of one
 * assistant item, or null when the observer has no current text. Disposing detaches silently.
 */
export function observeCodexReply(target: Target, changed: (text: string | null) => void, currentTarget: () => boolean = () => true): () => void {
  let socket: (WebSocket & { terminate?: () => void }) | undefined;
  let closed = false;
  let subscribed = false;
  let live = false;
  let requestId = 0;
  let pending: { method: Request; resolve: (answer: unknown) => void; reject: (error: Error) => void } | undefined;
  let bufferedChars = 0;
  const buffered: Notice[] = [];
  const seen = new Set<string>();
  let current: { id: string; text: string; completed: boolean } | undefined;
  let last: string | null = null;

  const close = (notify: boolean): void => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    pending?.reject(new Error("Codex observer closed"));
    pending = undefined;
    buffered.length = 0;
    seen.clear();
    current = undefined;
    last = null;
    try { if (socket?.terminate) socket.terminate(); else socket?.close(); } catch {}
    if (notify) {
      try { changed(null); } catch {}
    }
  };

  const failed = (): void => close(true);
  const timer = setTimeout(failed, SETUP_MS);
  timer.unref?.();
  const publish = (text: string | null): void => {
    if (closed || text === last) return;
    last = text;
    try { changed(text); } catch { close(false); }
  };

  const remember = (id: string): void => {
    seen.add(id);
    if (seen.size > MAX_ITEMS) throw new Error("Too many Codex items");
  };
  const update = (id: string, text: string, completed: boolean): void => {
    const prefix = previewPrefix(text);
    current = { id, text: prefix, completed: completed || prefix.length !== text.length };
    publish(prefix.trim() ? prefix : null);
  };

  const itemNotice = ({ method, params }: Notice): void => {
    if (method === "item/agentMessage/delta") {
      if (current && !current.completed && params.itemId === current.id && typeof params.delta === "string") {
        update(current.id, current.text + params.delta, false);
      }
      return;
    }
    const item = params.item;
    if (!object(item) || typeof item.id !== "string" || !item.id || typeof item.type !== "string") {
      throw new Error("Invalid Codex item");
    }
    if (method === "item/started") {
      if (seen.has(item.id)) return;
      remember(item.id);
      if (item.type === "agentMessage" && typeof item.text === "string") update(item.id, item.text, false);
      else if (current) {
        current = undefined;
        publish(null);
      }
    } else if (current?.id === item.id && item.type === "agentMessage" && typeof item.text === "string") {
      update(item.id, item.text, true);
    }
  };

  const receive = (data: unknown): void => {
    if (closed) return;
    if (typeof data !== "string" || data.length > MAX_FRAME) throw new Error("Invalid Codex frame");
    const message: unknown = JSON.parse(data);
    if (!object(message)) throw new Error("Invalid Codex message");
    if (message.id !== undefined) {
      // A message with both method and id is a server request (for example, approval).
      if (message.method !== undefined || message.id !== requestId || !pending) return;
      const waiting = pending;
      pending = undefined;
      if (message.error !== undefined || !Object.hasOwn(message, "result")) waiting.reject(new Error("Codex request failed"));
      else {
        if (waiting.method === "thread/resume") subscribed = true;
        waiting.resolve(message.result);
      }
      return;
    }
    const { method, params } = message;
    if (typeof method !== "string" || !object(params) || params.threadId !== target.threadId) return;
    if (method === "thread/closed" || method === "thread/archived"
      || (method === "turn/started" && object(params.turn) && params.turn.id !== target.turnId)
      || (method === "turn/completed" && object(params.turn) && params.turn.id === target.turnId)
      || (subscribed && method === "thread/status/changed" && object(params.status) && params.status.type !== "active")) {
      failed();
      return;
    }
    if (!subscribed || params.turnId !== target.turnId
      || (method !== "item/started" && method !== "item/completed" && method !== "item/agentMessage/delta")) return;
    if (live) itemNotice({ method, params });
    else {
      bufferedChars += data.length;
      if (buffered.length === MAX_SETUP_EVENTS || bufferedChars > MAX_SETUP_CHARS) throw new Error("Too many Codex events before verification");
      buffered.push({ method, params });
    }
  };

  const request = (method: Request, params: Json): Promise<unknown> => new Promise((resolve, reject) => {
    if (closed || !socket || socket.readyState !== WebSocket.OPEN) {
      reject(new Error("Codex observer is disconnected"));
      return;
    }
    pending = { method, resolve, reject };
    socket.send(JSON.stringify({ id: ++requestId, method, params }));
  });

  void (async () => {
    if (process.platform === "win32" || !isAbsolute(target.home) || !isAbsolute(target.path) || !target.threadId || !target.turnId) return failed();
    const [address, path, sessions] = await Promise.all([
      controlSocketTarget(target.home),
      realpath(target.path),
      realpath(join(target.home, "sessions")),
    ]);
    if (!rolloutInsideStore(sessions, path) || !path.endsWith(".jsonl")) return failed();
    const identity = await stat(path);
    if (closed || !identity.isFile()) return failed();
    const verifyPath = async (advertised: string): Promise<void> => {
      const actual = await realpath(advertised);
      if (actual !== path) throw new Error("Codex rollout changed");
      const file = await stat(actual);
      if (!file.isFile() || file.dev !== identity.dev || file.ino !== identity.ino) {
        throw new Error("Codex rollout changed");
      }
    };

    const connected = new WebSocket(`ws+unix://${address}:/`);
    socket = connected;
    connected.onmessage = socketHandler((event: MessageEvent) => receive(event.data), failed);
    await new Promise<void>((resolve, reject) => {
      connected.onopen = socketHandler(() => resolve(), failed);
      const disconnected = () => { reject(new Error("Codex socket disconnected")); failed(); };
      connected.onclose = socketHandler(disconnected, failed);
      connected.onerror = socketHandler(disconnected, failed);
    });
    const initialized = await request("initialize", {
      clientInfo: { name: "ovis", title: "Ovis", version: "0" },
      capabilities: { experimentalApi: false },
    });
    const agent = object(initialized) && typeof initialized.userAgent === "string" ? initialized.userAgent : "";
    const version = /^\S+\/(\d+)\.(\d+)\.(\d+)\b/.exec(agent);
    if (!version || Number(version[1]) !== 0 || Number(version[2]) < 177) return failed();
    if (closed) return;
    connected.send(JSON.stringify({ method: "initialized" }));
    // On the supported protocol omitting limit asks for all loaded IDs. An incomplete answer
    // can prove that a listed ID is loaded, but it cannot select another one in its place.
    const loaded = await request("thread/loaded/list", {});
    if (!object(loaded) || !Array.isArray(loaded.data) || !loaded.data.includes(target.threadId)) return failed();

    const thread = await request("thread/read", { threadId: target.threadId, includeTurns: false });
    await verifyPath(activeThreadPath(thread, target.threadId));
    if (closed || !currentTarget()) return failed();
    // 0.178 replays in-progress item/started with its text. Earlier versions can send a
    // suffix alone: ignore it and let the screen reader supply the preview.
    const resumed = await request("thread/resume", { threadId: target.threadId, excludeTurns: true });
    await verifyPath(activeThreadPath(resumed, target.threadId));
    if (closed) return;
    live = true;
    clearTimeout(timer);
    for (const notice of buffered.splice(0)) {
      if (closed) break;
      itemNotice(notice);
    }
  })().catch(failed);

  return () => close(false);
}

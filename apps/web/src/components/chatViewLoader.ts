import { useSyncExternalStore } from "react";
import { lazyChunk } from "../lib/lazyChunk.ts";
import { loadChatTimeline } from "./chatTimelineLoader.ts";
import type { ChatView } from "./ChatView.tsx";

export class ChatViewLoadError extends Error {}

let current: typeof ChatView | ChatViewLoadError | null = null;
const snapshot = () => current;
const listeners = new Set<() => void>();

const load = lazyChunk(async () => {
  void loadChatTimeline().catch(() => undefined);
  return (await import("./ChatView.tsx")).ChatView;
});

function publish(result: typeof ChatView | ChatViewLoadError): void {
  current = result;
  for (const listener of listeners) listener();
}

let started = false;
export function loadChatView(): void {
  if (started) return;
  started = true;
  void load().then(publish, (cause: unknown) => publish(new ChatViewLoadError("ChatView", { cause })));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  loadChatView();
  return () => { listeners.delete(listener); };
}

export function useChatView(): ReturnType<typeof snapshot> {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

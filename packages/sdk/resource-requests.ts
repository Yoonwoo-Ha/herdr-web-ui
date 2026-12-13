import { machinePath } from "../protocol/machines.ts";
import type { PaneReadResult, ReadFormat, ReadSource } from "../protocol/runtime-api.ts";
import type { PromptAnswer, PanePromptResponse } from "../protocol/pane-prompt.ts";
import { USAGE_PROVIDER_IDS } from "../protocol/usage.ts";

export const USAGE_PROVIDERS_QUERY = `providers=${USAGE_PROVIDER_IDS.join(",")}`;

type Read<T> = (url: string, init: RequestInit) => Promise<T>;

export async function readTranscript(
  read: Read<{ read: PaneReadResult }>, machineId: string, paneId: string,
  options: { source?: ReadSource | undefined; format?: ReadFormat | undefined; lines?: number | undefined; signal?: AbortSignal | undefined },
) {
  const query = new URLSearchParams({ pane_id: paneId });
  if (options.source !== undefined) query.set("source", options.source);
  if (options.format !== undefined) query.set("format", options.format);
  if (options.lines !== undefined) query.set("lines", String(options.lines));
  const body = await read(machinePath(machineId, `pane/read?${query}`), { method: "GET", ...(options.signal && { signal: options.signal }) });
  return body.read;
}

export function promptState(read: Read<PanePromptResponse>, machineId: string, paneId: string, signal?: AbortSignal) {
  return read(machinePath(machineId, `pane/prompt?pane_id=${encodeURIComponent(paneId)}`), { ...(signal && { signal }) });
}

export async function answerPrompt(
  post: (url: string, body: PromptAnswer, signal?: AbortSignal) => Promise<unknown>,
  machineId: string, answer: PromptAnswer, signal?: AbortSignal,
): Promise<void> {
  await post(machinePath(machineId, "pane/prompt/answer"), answer, signal);
}

export function searchPath(machineId: string, paneId: string, query: string, page: {
  before?: string | undefined; historyId?: string | undefined;
}): string {
  const params = new URLSearchParams({ pane_id: paneId, q: query });
  if (page.before !== undefined) params.set("before", page.before);
  if (page.historyId !== undefined) params.set("history_id", page.historyId);
  return machinePath(machineId, `pane/conversation/search?${params}`);
}

export function filePath(machineId: string, operation: "file" | "stat" | "text", path: string, paneId?: string | null, download = false, render = false): string {
  const query = new URLSearchParams();
  if (operation === "text" && paneId) query.set("pane_id", paneId);
  query.set("path", path);
  if (operation !== "text" && paneId) query.set("pane_id", paneId);
  if (download) query.set("download", "1");
  if (render) query.set("render", "1");
  return machinePath(machineId, `fs/${operation}?${query}`);
}

export function attachment(paneId: string, data: string, contentType: string, name?: string) {
  return { pane_id: paneId, content_type: contentType, data_base64: data, ...(name !== undefined && { name }) };
}

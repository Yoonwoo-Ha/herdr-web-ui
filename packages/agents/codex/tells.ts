import { realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import type { Agent, Written } from "../agent.ts";
import { jsonOf } from "../models.ts";

/**
 * Codex answers in a server of its own that all its terminals share, and which tells every program that has a
 * conversation open what is written in it, letter by letter, from the beginning of the text that it is at. Its record has
 * a text only when that is whole.
 */
const AGAIN_MS = 2_000;
/** Before this one it did not tell the beginning. */
const SINCE = 178;

const Answer = z.object({ id: z.number(), result: z.optional(z.unknown()), error: z.optional(z.unknown()), method: z.optional(z.undefined()) });
const item = z.object({ type: z.string(), id: z.string(), text: z.optional(z.string()) });
const Said = z.discriminatedUnion("method", [
  z.object({ method: z.literal("item/started"), params: z.object({ threadId: z.string(), item }) }),
  z.object({ method: z.literal("item/agentMessage/delta"), params: z.object({ threadId: z.string(), itemId: z.string(), delta: z.string() }) }),
  z.object({ method: z.literal("item/completed"), params: z.object({ threadId: z.string(), item }) }),
  z.object({ method: z.literal("turn/completed"), params: z.object({ threadId: z.string() }) }),
]);

export const tells: NonNullable<Agent["tells"]> = (record, hear) => {
  const [, home, thread] = /^(.*)[\\/]sessions[\\/].*-([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl(?:\.zst)?$/.exec(record ?? "") ?? [], end = new AbortController();
  void (async () => {
    for (; home && thread && !end.signal.aborted; await Bun.sleep(AGAIN_MS)) {
      // none runs, or it does not have this conversation
      await listen(join(home, "app-server-control", "app-server-control.sock"), thread, hear, end.signal).catch(() => {});
      if (!end.signal.aborted) hear(null);
    }
  })();
  return () => end.abort();
};

async function listen(link: string, thread: string, hear: (written: Written | null) => void, signal: AbortSignal): Promise<void> {
  // it may be a link into a folder that everybody on this PC may write in, where its own path is too long for a socket
  const path = await realpath(link), own = await stat(path);
  if (!own.isSocket() || own.uid !== process.getuid?.() || signal.aborted) return;
  const socket = new WebSocket(`ws+unix://${path}:/`), answers: ((answer: z.infer<typeof Answer>) => void)[] = [];
  const ended = new Promise<never>((_, reject) => { socket.onclose = () => reject(new Error("Codex ended")); });
  const ask = async (method: string, params: object): Promise<unknown> => {
    socket.send(JSON.stringify({ id: answers.length, method, params }));
    const { result, error } = await Promise.race([ended, new Promise<z.infer<typeof Answer>>((resolve) => answers.push(resolve))]);
    if (error) throw new Error(`Codex refuses ${method}`);
    return result;
  };
  let now: Written & { of: string } | null = null, parts = 0;
  const say = (written: typeof now): void => { if (!signal.aborted) hear(now = written); };
  socket.onmessage = ({ data }) => {
    const message = jsonOf((read: unknown) => read)(String(data)), answer = Answer.safeParse(message).data, said = Said.safeParse(message).data;
    if (answer) answers[answer.id]?.(answer);
    if (said?.params.threadId !== thread) return;
    if (said.method === "turn/completed") say(null);
    else if (said.method === "item/agentMessage/delta") { if (now?.of === said.params.itemId) say({ ...now, text: now.text + said.params.delta }); }
    else if (said.params.item.type !== "agentMessage") return;
    else if (said.method === "item/started") say({ of: said.params.item.id, part: ++parts, text: said.params.item.text ?? "" });
    else if (now?.of === said.params.item.id) say({ ...now, text: said.params.item.text ?? now.text, over: true });
  };
  const close = (): void => socket.close();
  signal.addEventListener("abort", close);
  try {
    await Promise.race([ended, new Promise((resolve) => { socket.onopen = resolve; })]);
    const { userAgent } = z.object({ userAgent: z.string() }).parse(await ask("initialize", { clientInfo: { name: "ovis", title: "Ovis", version: "0" }, capabilities: { experimentalApi: false } }));
    if (!(Number(/^[^/]+\/0\.(\d+)\./.exec(userAgent)?.[1]) >= SINCE)) return;
    socket.send(JSON.stringify({ method: "initialized" }));
    // one that it does not have open it would open for us
    if (!z.object({ data: z.array(z.string()) }).parse(await ask("thread/loaded/list", {})).data.includes(thread)) return;
    await ask("thread/resume", { threadId: thread, excludeTurns: true });
    await ended;
  } finally {
    signal.removeEventListener("abort", close);
    socket.close();
  }
}

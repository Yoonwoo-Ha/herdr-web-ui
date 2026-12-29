import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Written } from "../agent.ts";
import { tells } from "./tells.ts";

const until = async (done: () => boolean): Promise<void> => { while (!done()) await Bun.sleep(5); };

const [OPEN, OTHER] = ["01a2a78c-6142-79b1-835e-d7bb8b0ce212", "01a2a78c-64d1-7bc0-9d7c-92460d25c2c6"] as const;

// a socket of Windows does not say whose it is, so none is listened to there
it.skipIf(process.platform === "win32")("tells what is written in its conversation, and asks for none that Codex does not have open", async () => {
  const home = mkdtempSync(join(tmpdir(), "codex-")), asked: string[] = [];
  mkdirSync(join(home, "app-server-control"));
  using server = Bun.serve({
    unix: join(home, "app-server-control/app-server-control.sock"),
    fetch: (request, own) => own.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: {
      message(socket, said) {
        const { id, method, params } = JSON.parse(String(said)) as { id?: number; method: string; params: { threadId?: string } };
        asked.push(method);
        const tell = (method: string, params: object): unknown => socket.send(JSON.stringify({ method, params: { threadId: OPEN, turnId: "t", ...params } }));
        if (id !== undefined) socket.send(JSON.stringify({ id, result: method === "initialize" ? { userAgent: "Codex Desktop/0.180.0 (Ubuntu)" } : method === "thread/loaded/list" ? { data: [OPEN] } : {} }));
        if (method !== "thread/resume") return;
        expect(params.threadId).toBe(OPEN);
        // it begins with all of the text that it is at
        tell("item/started", { item: { type: "agentMessage", id: "a", text: "Two" } });
        tell("item/agentMessage/delta", { itemId: "a", delta: " of" });
        tell("item/agentMessage/delta", { threadId: OTHER, itemId: "a", delta: " another one" });
        tell("item/started", { item: { type: "reasoning", id: "b" } });
        tell("item/completed", { item: { type: "agentMessage", id: "a", text: "Two of them." } });
        tell("turn/completed", { turn: { id: "t" } });
      },
    },
  });
  try {
    const heard = new Map<string, (Written | null)[]>([OPEN, OTHER].map((id) => [id, []]));
    const stops = [...heard].map(([id, said]) => tells(join(home, `sessions/2026/12/24/rollout-2026-12-24T19-15-24-${id}.jsonl`), (written) => said.push(written)));
    await until(() => heard.get(OPEN)!.length === 4 && heard.get(OTHER)!.length === 1);
    for (const stop of stops) stop();
    expect(heard.get(OPEN)!.map((written) => written && [written.text, written.over ?? false])).toEqual([["Two", false], ["Two of", false], ["Two of them.", true], null]);
    expect(heard.get(OTHER)).toEqual([null]);
    expect(asked.filter((method) => method === "thread/resume")).toHaveLength(1);
  } finally {
    await server.stop(true);
    rmSync(home, { recursive: true });
  }
});

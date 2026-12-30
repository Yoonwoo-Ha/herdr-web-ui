import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Written } from "../agent.ts";
import { tells } from "./tells.ts";

const until = async (done: () => boolean): Promise<void> => { while (!done()) await Bun.sleep(5); };

it("tells what is written in its conversation, of a text whose beginning it heard, until the turn is over", async () => {
  const state = mkdtempSync(join(tmpdir(), "opencode-")), before = process.env["XDG_STATE_HOME"], says: ((event: object) => void)[] = [];
  using service = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: ({ headers }) => headers.get("authorization") !== `Basic ${btoa("opencode:secret")}` ? new Response(null, { status: 401 })
    : new Response(new ReadableStream({ start: (stream) => { says.push((event) => stream.enqueue(`event: changed\r\ndata:${JSON.stringify(event)}\r\n\r\n`)); } })) });
  try {
    process.env["XDG_STATE_HOME"] = state;
    mkdirSync(join(state, "opencode"));
    writeFileSync(join(state, "opencode/service.json"), JSON.stringify({ url: service.url.origin, password: "secret", pid: 1, version: "2.2.2" }));
    const heard: (Written | null)[] = [], stop = tells("/x/opencode.db#ses_a", (written) => heard.push(written));
    const say = (type: string, sessionID: string, more: object = {}): void => says.at(-1)!({ type: `session.${type}`, data: { sessionID, assistantMessageID: "m", ordinal: 0, ...more } });
    await until(() => says.length === 1);
    say("text.delta", "ses_a", { delta: "the end of a text" });
    say("text.started", "ses_b");
    say("text.delta", "ses_b", { delta: "Of another one" });
    say("text.started", "ses_a");
    say("text.delta", "ses_a", { delta: "Two of" });
    say("text.delta", "ses_a", { delta: " them" });
    say("text.ended", "ses_a", { text: "Two of them." });
    say("execution.succeeded", "ses_a");
    await until(() => heard.length === 6);
    expect(heard.map((written) => written && [written.text, written.over ?? false])).toEqual([null, ["", false], ["Two of", false], ["Two of them", false], ["Two of them.", true], null]);
    stop();
    // somebody else comes while the other conversation is written
    const other: (Written | null)[] = [];
    tells("/x/opencode.db#ses_b", (written) => other.push(written))();
    expect(other.map((written) => written?.text)).toEqual(["Of another one"]);
    expect(says).toHaveLength(1);
  } finally {
    if (before === undefined) delete process.env["XDG_STATE_HOME"]; else process.env["XDG_STATE_HOME"] = before;
    rmSync(state, { recursive: true });
  }
});

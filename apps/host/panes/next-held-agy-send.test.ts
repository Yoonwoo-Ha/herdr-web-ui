import { expect, it } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Chats } from "../../../packages/api/chats.ts";
import { createNext } from "../../../packages/api/index.ts";
import type { Input, Runtime } from "../../../packages/api/runtime.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { proving } from "./next-held.ts";

const line = (step: number, type: string, content: string) => JSON.stringify({ step_index: step, type, status: "DONE", content }) + "\n";

for (const mode of ["resume", "linked", "wrong"] as const) it.skipIf(process.platform !== "linux")(`AGY stopped sibling: ${mode}`, () =>
  withTempDir("next-agy-resume-", async (dir) => {
    const root = realpathSync(dir), session = "01234567-89ab-4cde-8f01-23456789abcd";
    const lock = join(root, "presence", session + ".lock"), path = join(root, "brain", session, ".system_generated", "logs", "transcript_full.jsonl");
    const database = join(root, "conversations", session + ".db"), other = join(dirname(database), "different.db");
    for (const entry of [lock, path, database]) mkdirSync(dirname(entry), { recursive: true });
    for (const entry of [lock, database, other]) writeFileSync(entry, "");
    writeFileSync(path, line(0, "USER_INPUT", "What is in the record?") + line(1, "PLANNER_RESPONSE", "The recorded answer."));
    const args = ["--resume", mode !== "wrong" ? session : "11111111-1111-1111-1111-111111111111"];
    const profile = mode === "linked" ? join(root, "profile") : root;
    if (mode === "linked") symlinkSync(root, profile);
    const child = Bun.spawn(["python3", new URL("../agents/agy/agy-resume-fixture.py", import.meta.url).pathname, lock, database, other, ...args], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    const stream = child.stdout.getReader(), decode = new TextDecoder();
    let pending = "";
    const next = async () => {
      while (!pending.includes("\n")) {
        const read = await stream.read();
        if (read.done) throw new Error("The test PTY ended");
        pending += decode.decode(read.value, { stream: true });
      }
      const newline = pending.indexOf("\n"), result = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      return result;
    };
    const command = async (name: string) => {
      await child.stdin.write(name + "\n");
      await child.stdin.flush();
      expect(await next()).toBe("ok");
    };
    const home = process.env["ANTIGRAVITY_APP_DATA_DIR"];
    process.env["ANTIGRAVITY_APP_DATA_DIR"] = profile;
    try {
      const { active } = JSON.parse(await next()) as { active: number };
      const inputs: Input[] = [];
      let draft = "", mark = "1";
      const screen = async () => ["History", "─".repeat(52), "> " + draft, "─".repeat(52), "? for shortcuts"].join("\n");
      const runtime = {
        screen,
        type: async (_pane: string, input: Input) => {
          inputs.push(input);
          if ("text" in input) {
            draft = input.text;
            if (mode === "resume") await command("switch");
          } else if ("key" in input && input.key === "enter") {
            draft = "";
            mark = "2";
          }
        },
        kind: "herdr", state: async () => ({ agent: "agy", mark, status: "idle" }),
        running: async () => ({ folder: root, session: null, processes: [{ pid: active, argv: ["agy", ...args] }] }),
        history: async () => "No recorded text on this terminal screen",
      } as unknown as Runtime;
      const recovered = new Chats(proving(runtime));
      await command("stream");
      const page = await recovered.read("p");
      if (mode === "wrong") {
        expect(recovered.selection("p")).toBe("");
        const host = createNext(proving(runtime));
        for (const conversation of [page.conversation, null, undefined, "previous"]) {
          const response = await host.fetch(new Request("http://pc/v1/panes/p/message", { method: "POST",
            body: JSON.stringify({ request: crypto.randomUUID(), text: "Wrong destination", files: [], conversation }),
          }));
          expect(await response!.json()).toMatchObject({ result: "refused", why: "conversation" });
        }
        expect(inputs).toEqual([]);
        return;
      }
      expect(recovered.selection("p")).toBeTruthy();
      expect(await recovered.hasLeft("p", page.conversation)).toBe(false);
      await command("close");
      expect(await new Chats(proving(runtime)).read("p")).toMatchObject({ conversation: page.conversation, entries: page.entries });
      await command("other");
      expect(await recovered.hasLeft("p", page.conversation)).toBe(true);
      await command("initial");
      const nextHost = createNext(proving(runtime));
      const send = async () => (await nextHost.fetch(new Request("http://pc/v1/panes/p/message", { method: "POST",
        body: JSON.stringify({ request: crypto.randomUUID(), text: "Check the destination", files: [], conversation: page.conversation }),
      })))!.json();
      if (mode === "linked") {
        expect(await send()).toMatchObject({ result: "delivered" });
        expect(inputs).toEqual([{ text: "Check the destination" }, { key: "enter" }]);
        return;
      }
      // The CLI switches streams after paste, while the original DB is still open.
      expect(await send()).toMatchObject({ result: "unclear" });
      expect(inputs).toEqual([{ text: "Check the destination" }]);
      draft = "";
      expect(await send()).toMatchObject({ result: "refused", why: "conversation" });
      expect(inputs).toHaveLength(1);
    } finally {
      if (home === undefined) delete process.env["ANTIGRAVITY_APP_DATA_DIR"];
      else process.env["ANTIGRAVITY_APP_DATA_DIR"] = home;
      await child.stdin.write("quit\n");
      await child.stdin.end();
      await child.exited;
    }
  }), 15_000);

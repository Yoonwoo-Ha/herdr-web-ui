import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { matchCodexTranscript } from "./codex.ts";

test("a competing Codex history cannot claim the screen based only on a superseded prompt (#2699)", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 999 }), fc.boolean(), (task, reverse) => {
    const prompt = "Start the local development server.";
    const address = `http://127.0.0.1:${4000 + task}`;
    const answer = `The local server is ready. [${address}](${address}) is the address.\n\nUse a development account to sign in.`;
    const event = (payload: unknown) => JSON.stringify({ type: "event_msg", payload });
    const turn = (id: string, asked: string, said: string) => [
      event({ type: "item_completed", turn_id: id, item: { type: "UserMessage", content: [{ text: asked }] } }),
      JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: said }] } }),
      event({ type: "task_complete", turn_id: id, last_agent_message: said }),
    ].join("\n");
    const screen = [
      `› ${prompt}`, "", `• The local server is ready. ${address} (${address}) is the address.`, "",
      "  Use a development account to sign in.", "", "  Worked for 17s • 3:50 PM", "",
      "  1 background terminal running · /ps to view · /stop to close", "", "  ⚠ weekly limit: 12% left · /status", "",
      "› Ask Codex to do anything", "", "  GPT-6.1 Terra xhigh Fast · main · Context 49% left", "  ← for agents · ? for shortcuts",
    ].join("\n");
    const owner = { path: "own", text: turn("own-1", prompt, answer) };
    const old = turn("other-1", prompt, "The lockfile tracks several libraries that were not changed by the parser update.");
    const other = { path: "other", text: `${old}\n${turn("other-2", "Summarize the release notes.", "The release contains fixes for desktop reconnects and for reviewing generated patches on a phone.")}` };
    const candidates = reverse ? [other, owner] : [owner, other];
    expect(matchCodexTranscript(screen, candidates, new Set(), new Map(), false, new Set(["own", "other"]))).toBe("own");
  }));
});

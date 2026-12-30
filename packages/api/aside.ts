import type { Records } from "../agents/agent.ts";
import { runProgram } from "../agents/models.ts";
import { type AsideAnswer, type AsideQuestion, isSaid } from "../wire/v1.ts";
import type { Chats } from "./chats.ts";

/** Each is a whole agent at work. */
const AT_ONCE = 4;
const PATIENCE_MS = 150_000, PULSE_MS = 3_000;
/** So much of what was said is told where no copy of it can be asked, and so much of what was asked beside it. */
const TOLD_CHARS = 12_000, ANSWER_CHARS = 32_000;

const ASKED = "The user asks a side question (/btw) while the main task may still be running.", RULES = "Answer it briefly and directly from what the conversation knows. You may read files to check, but do not edit files, run commands that change anything, or carry on with the main task.";

/** The questions somebody asks beside a pane's conversation: its agent answers each in a run of its own, while the one in the pane works on. */
export class Asides {
  /** What ends each that is still asked, and when all of it is over and cleared away. */
  #asked = new Map<AbortController, Promise<unknown>>();
  /** When there is no more time to clear anything away. */
  #ended = new AbortController();
  constructor(private readonly chats: Chats) {}

  /** The answer, once it is there. `over` ends it, and is told when nobody waits for it any more; `done` hears that it is over. */
  ask(pane: string, asked: AsideQuestion, over: AbortController, done?: () => void): Response {
    const encoder = new TextEncoder();
    let pulse: Timer | undefined, heard = true;
    return new Response(new ReadableStream<Uint8Array>({
      start: (stream) => {
        // no proxy takes a silent answer for a dead one
        pulse = setInterval(() => stream.enqueue(encoder.encode(" ")), PULSE_MS);
        const say = (answer: AsideAnswer): void => {
          clearInterval(pulse);
          if (heard) { stream.enqueue(encoder.encode(JSON.stringify(answer))); stream.close(); }
          heard = false;
          done?.();
        };
        if (this.#asked.size >= AT_ONCE) return say({ failed: "busy" });
        this.#asked.set(over, this.#answer(pane, asked, over.signal, say).catch(() => say({ failed: "failed" })).finally(() => this.#asked.delete(over)));
      },
      cancel: () => { heard = false; clearInterval(pulse); over.abort(); },
      // the host packs a finished `application/json`, and would wait for the end of this one
    }), { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" } });
  }

  /** Ends all that is still asked; over once nothing of it is left. */
  async stop(): Promise<void> {
    for (const over of this.#asked.keys()) over.abort();
    setTimeout(() => this.#ended.abort(), 3_000).unref();
    await Promise.all(this.#asked.values());
  }

  async #answer(pane: string, { conversation, question, before }: AsideQuestion, signal: AbortSignal, say: (answer: AsideAnswer) => void): Promise<void> {
    const began = Date.now(), { agent, folder, processes, chat } = await this.chats.find(pane, "", true), aside = agent?.aside;
    if (!aside) return say({ failed: "unsupported" });
    if (!chat) return say({ failed: "no_conversation" });
    if (chat.conversation !== conversation) return say({ failed: "conversation" });
    if (!chat.sure) return say({ failed: "unsure" });
    const words = [
      `${ASKED} ${aside.copies ? "You are a copy of the conversation that is thrown away after the answer: nothing here reaches the main task." : "This is a conversation of its own that is thrown away after the answer; the end of the main one is below."} ${RULES}`,
      aside.copies ? "" : `<main-conversation>\n${await ended(chat.records, chat.record)}\n</main-conversation>`,
      before.length > 0 ? `Asked beside it before:\n${newest(before.map(({ question, answer }) => `Question: ${question}\nAnswer: ${answer}`))}` : "",
      `Side question: ${question}`,
    ].filter(Boolean).join("\n\n");
    const { argv, input, folder: at, env = {}, left: keeps } = await aside.run(chat.record, folder, words, signal, processes);
    let text = "", failed = false, left = keeps;
    try {
      const end = await runProgram(argv, input, (line) => { const said = aside.read(line); text = said?.text ?? text; failed ||= said?.failed === true; left ??= said?.left; }, { folder: at, env, ms: PATIENCE_MS - (Date.now() - began), signal });
      text = text.trim();
      // what one said that was ended, or that broke off, is no answer
      say(end === "late" ? { failed: "too_slow" } : end !== "done" || failed || !text ? { failed: "failed" }
        : { answer: text.length > ANSWER_CHARS ? `${text.slice(0, ANSWER_CHARS - 2)}\n…` : text, ...!aside.copies && { retold: true } });
    } finally { if (left !== undefined) await aside.clear?.(left, this.#ended.signal).catch(() => {}); }
  }
}

/** How a conversation ends, in the words of both. */
async function ended(records: Records, record: string): Promise<string> {
  const { entries } = (await records.read(record))!;
  return newest(entries.flatMap((entry) => isSaid(entry) && entry.text !== "" ? [`${entry.type === "user" ? "User" : entry.type === "text" ? "Assistant" : "Message from another session"}: ${entry.text.length > 3_000 ? `${entry.text.slice(0, 3_000)}…` : entry.text}`] : []));
}
/** The last of `parts` that there is room for. */
function newest(parts: readonly string[]): string {
  let room = TOLD_CHARS;
  return parts.slice(parts.findLastIndex((part) => (room -= part.length) < 0) + 1).join("\n\n") || parts.at(-1)?.slice(0, TOLD_CHARS) || "";
}

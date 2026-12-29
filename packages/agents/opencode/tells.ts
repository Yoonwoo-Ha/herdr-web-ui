import { request } from "node:http";
import { join } from "node:path";
import * as z from "zod/mini";
import type { Agent, Written } from "../agent.ts";
import { homedir, readJson } from "../homes.ts";
import { jsonOf } from "../models.ts";

/**
 * OpenCode answers in a service of its own, which tells whoever listens what is written in every conversation, letter by
 * letter; its record has a text only when that is whole. What was written before one listened it does not tell again: so
 * it is listened to for a while after nobody asks any more, and a text whose beginning was missed is left to the record.
 */
const LINGER_MS = 60_000, AGAIN_MS = 1_000;

/** What the service writes down for its own terminals, in a file for this person only. */
const Service = z.object({ password: z.string(), url: z.string().check(z.regex(/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/)) });
const text = { sessionID: z.string(), assistantMessageID: z.string(), ordinal: z.number() };
const Said = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session.text.started"), data: z.object(text) }),
  z.object({ type: z.literal("session.text.delta"), data: z.object({ ...text, delta: z.string() }) }),
  z.object({ type: z.literal("session.text.ended"), data: z.object({ ...text, text: z.string() }) }),
  z.object({ type: z.enum(["session.step.failed", "session.retry.scheduled", "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]), data: z.object({ sessionID: z.string() }) }),
]);

type Hear = (written: Written | null) => void;
/** By conversation, who listens to it, and what it writes now. */
const ears = new Map<string, Set<Hear>>(), writes = new Map<string, Written & { of: string }>();
let parts = 0, open: AbortController | undefined, unheard: Timer | undefined;

export const tells: NonNullable<Agent["tells"]> = (record, hear) => {
  const session = record?.slice(record.lastIndexOf("#") + 1) ?? "", beside = ears.get(session) ?? new Set();
  ears.set(session, beside.add(hear));
  clearTimeout(unheard);
  if (!open) void listen(open = new AbortController());
  // one that is whole the record has by now, or gets at once
  const now = writes.get(session);
  hear(now?.over ? null : now ?? null);
  return () => {
    beside.delete(hear);
    if (beside.size === 0 && ears.get(session) === beside) ears.delete(session);
    if (ears.size > 0) return;
    clearTimeout(unheard);
    unheard = setTimeout(() => { open?.abort(); open = undefined; }, LINGER_MS);
    unheard.unref();
  };
};

async function listen({ signal }: AbortController): Promise<void> {
  for (; !signal.aborted; await Bun.sleep(AGAIN_MS)) {
    // none runs, or it has ended: another one may come
    await events(signal).catch(() => {});
    for (const session of writes.keys()) say(session, null);
  }
}

async function events(signal: AbortSignal): Promise<void> {
  const service = await readJson(join(process.env["XDG_STATE_HOME"] || join(homedir(), ".local", "state"), "opencode", "service.json"), Service);
  if (!service) return;
  await new Promise<void>((resolve, reject) => {
    // `fetch` would ask a proxy of the surroundings for this PC's own address
    request(new URL(`/api/event`, service.url), { agent: false, signal, headers: { authorization: `Basic ${btoa(`opencode:${service.password}`)}` } }, (answer) => {
      let rest = "";
      answer.setEncoding("utf8").on("data", (more: string) => {
        const events = (rest + more).split("\n\n");
        rest = events.pop()!;
        for (const event of events) if (/^data: .*"type":"session\.(?:text|step|retry|execution)\./.test(event)) hear(jsonOf((read: unknown) => read)(event.slice("data: ".length)));
      }).on("close", resolve).on("error", reject);
      if (answer.statusCode !== 200) answer.destroy();
    }).on("error", reject).end();
  });
}

function hear(event: unknown): void {
  const said = Said.safeParse(event).data;
  if (!said) return;
  const session = said.data.sessionID, of = "ordinal" in said.data ? `${said.data.assistantMessageID} ${said.data.ordinal}` : "", now = writes.get(session);
  if (said.type === "session.text.started") say(session, { of, part: ++parts, text: "" });
  else if (said.type === "session.text.delta") { if (now?.of === of) say(session, { ...now, text: now.text + said.data.delta }); }
  else if (said.type === "session.text.ended") { if (now?.of === of) say(session, { ...now, text: said.data.text, over: true }); }
  else say(session, null);
}

function say(session: string, written: Written & { of: string } | null): void {
  if (written) writes.set(session, written); else writes.delete(session);
  for (const hear of ears.get(session) ?? []) hear(written);
}

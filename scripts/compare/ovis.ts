import type { ConversationResponse } from "../../packages/protocol/conversation.ts";
import type { SessionSnapshot } from "../../packages/protocol/protocol.ts";
import { pushPaneTitle } from "../../packages/protocol/notify-policy.ts";
import type { InteractivePrompt } from "../../packages/protocol/pane-prompt.ts";
import { SUBMIT_TIMEOUT_MS, submitFrame } from "../../packages/protocol/submit.ts";
import type { Answer, Chat, Entity, Entry, Event, Message, Question, Receipt } from "../../packages/wire/v1.ts";

/** What either Ovis answers, in the words of the new one (packages/wire/v1.ts). What each makes up for itself, an id or a time, is left out. */
export interface Ovis {
  list(): Promise<unknown>;
  question(pane: string): Promise<unknown>;
  chat(pane: string): Promise<unknown>;
  /** The option by its place. */
  answer(pane: string, option: number): Promise<Receipt["result"]>;
  message(pane: string, text: string): Promise<Receipt["result"]>;
}

/** The new Ovis does not have this yet. */
export class Missing extends Error {}

export type Ask = (path: string, init?: RequestInit) => Promise<Response>;
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify(body) });
const byId = <T extends { id: string }>(items: readonly T[], tell: (item: T) => object) => Object.fromEntries(items.map((item) => [item.id, tell(item)]));
const withoutId = (entry: Entry) => { const { id: _, ...rest } = entry; return rest; };

const STATUSES = new Set(["idle", "working", "blocked", "done"]);
/** Why the old one did not send a message that stands in the terminal by then. */
const TYPED = new Set(["submit_partial", "submit_changed", "pasted_not_sent"]);

export function oldOvis(ask: Ask, origin: string): Ovis {
  const read = async <T>(path: string): Promise<T> => {
    const answer = await ask(path);
    if (!answer.ok) throw new Error(`The old Ovis answers ${path} with ${answer.status}`);
    return await answer.json() as T;
  };
  const prompt = async (pane: string) => (await read<{ prompt: InteractivePrompt | null }>(`/api/pane/prompt?pane_id=${encodeURIComponent(pane)}`)).prompt;
  return {
    async list() {
      const { snapshot } = (await read<{ machines: { id: string; snapshot: SessionSnapshot }[] }>("/api/machines")).machines.find(({ id }) => id === "local")!;
      return {
        order: snapshot.workspaces.map(({ workspace_id }) => workspace_id),
        workspaces: byId(snapshot.workspaces.map((workspace) => ({ ...workspace, id: workspace.workspace_id })), ({ id, label }) => ({
          name: label, panes: snapshot.panes.filter(({ workspace_id }) => workspace_id === id).map(({ pane_id }) => pane_id),
        })),
        panes: byId(snapshot.panes.map((pane) => ({ ...pane, id: pane.pane_id })), (pane) => ({
          agent: pane.agent ?? null, status: STATUSES.has(pane.agent_status) ? pane.agent_status : "unknown", folder: pane.foreground_cwd || pane.cwd || "",
          // the sign some agents set before it is left off by the new one on purpose
          title: pushPaneTitle(pane).replace(/^✳ /, ""),
        })),
      };
    },
    async question(pane) {
      const shown = await prompt(pane);
      return shown && {
        text: shown.question || shown.title, about: shown.body || null, options: shown.options.map(({ label, description }) => ({ label, detail: description ?? null })),
        many: shown.multi_select, write: shown.custom_option_index !== null,
      };
    },
    async chat(pane) {
      const { source, turns } = await read<ConversationResponse>(`/api/pane/conversation?pane_id=${encodeURIComponent(pane)}&prompts=10`);
      return {
        from: source === "scrollback" ? "screen" : "record",
        entries: turns.flatMap(({ role, ts, parts }): object[] => {
          const at = ts ? Date.parse(ts) : null;
          if (role === "user") return [{ type: "user", at, text: parts.flatMap((part) => part.kind === "text" ? part.text : []).join("\n"), files: parts.flatMap((part) => part.kind === "image" ? part.ref : []) }];
          return parts.flatMap((part): object[] => part.kind === "text" || part.kind === "thinking" ? [{ type: part.kind, at, text: part.text }]
            : part.kind === "tool" ? [{ type: "tool", at, name: part.name, summary: part.summary, ok: part.error ? false : part.state === "ok" ? true : null, detail: part.output !== "" || part.input !== "" }] : []);
        }),
      };
    },
    async answer(pane, option) {
      const answer = await ask("/api/pane/prompt/answer", post({ pane_id: pane, prompt_id: (await prompt(pane))?.id ?? "none", option_index: option }));
      if (answer.ok) return "delivered";
      if ((await answer.json() as { error: { answer_typed?: boolean } }).error.answer_typed) return "unclear";
      return answer.status === 409 ? "gone" : "refused";
    },
    async message(pane, text) {
      const socket = new WebSocket(`${origin.replace("http", "ws")}/ws`);
      try {
        return await new Promise((resolve, reject) => {
          // how long the page waits too
          setTimeout(() => { reject(new Error("The old Ovis never said what became of the message")); }, SUBMIT_TIMEOUT_MS).unref();
          socket.addEventListener("close", () => { reject(new Error("The old Ovis closed the WebSocket")); });
          socket.addEventListener("open", () => { socket.send(JSON.stringify(submitFrame(1, pane, text, { payload: `\x1b[200~${text.replaceAll("\n", "\r")}\x1b[201~` }))); });
          socket.addEventListener("message", ({ data }) => {
            const frame = JSON.parse(data as string) as { type: string; ok: boolean; code?: string; message?: string };
            if (frame.type === "error") reject(new Error(frame.message));
            if (frame.type === "submit-result") resolve(frame.ok ? "delivered" : TYPED.has(frame.code ?? "") ? "unclear" : "refused");
          });
        });
      } finally { socket.close(); }
    },
  };
}

export function newOvis(ask: Ask): Ovis {
  const entities = async (): Promise<Entity[]> => {
    const stop = new AbortController();
    try {
      const answer = await ask("/v1/events", { signal: AbortSignal.any([stop.signal, AbortSignal.timeout(10_000)]) });
      if (answer.status === 404) throw new Missing("/v1/events");
      if (!answer.ok) throw new Error(`The new Ovis answers /v1/events with ${answer.status}`);
      const reader = answer.body!.pipeThrough(new TextDecoderStream()).getReader();
      let text = "";
      while (!text.includes("\n\n")) {
        const { value, done } = await reader.read();
        if (done) throw new Error("/v1/events ended before its first event");
        text += value;
      }
      const event = JSON.parse(text.slice("data: ".length, text.indexOf("\n\n"))) as Event;
      return event.type === "all" ? event.entities : [];
    } finally { stop.abort(); }
  };
  const of = <K extends Entity["kind"]>(all: Entity[], kind: K) => all.filter((entity): entity is Extract<Entity, { kind: K }> => entity.kind === kind);
  const shown = async (pane: string): Promise<Question | undefined> => of(await entities(), "question").find((question) => question.pane === pane);
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const answer = await ask(path, init);
    const body = await answer.json() as T & { error?: { code: string } };
    if (body.error?.code === "not_found" && answer.status === 404) throw new Missing(path);
    if (body.error) throw new Error(`The new Ovis answers ${path} with ${answer.status} ${body.error.code}`);
    return body;
  };
  const panePath = (pane: string, what: string): string => `/v1/panes/${encodeURIComponent(pane)}/${what}`;
  return {
    async list() {
      const all = await entities();
      return {
        order: of(all, "pc")[0]!.workspaces,
        workspaces: byId(of(all, "workspace"), ({ name, panes }) => ({ name, panes })),
        panes: byId(of(all, "pane"), ({ agent, status, folder, title }) => ({ agent: agent?.id ?? null, status, folder, title })),
      };
    },
    async question(pane) {
      const question = await shown(pane);
      return question ? { text: question.text, about: question.about, options: question.options.map(({ label, detail }) => ({ label, detail })), many: question.many, write: question.write } : null;
    },
    async chat(pane) {
      const { from, entries } = await call<Chat>(panePath(pane, "chat"));
      return { from, entries: entries.map(withoutId) };
    },
    async answer(pane, option) {
      const question = await shown(pane);
      const given: Answer = { request: crypto.randomUUID(), question: question?.id ?? "none", options: question?.options[option] ? [question.options[option].id] : [], text: null };
      return (await call<Receipt>(panePath(pane, "answer"), post(given))).result;
    },
    async message(pane, text) {
      const given: Message = { request: crypto.randomUUID(), text, files: [] };
      return (await call<Receipt>(panePath(pane, "message"), post(given))).result;
    },
  };
}

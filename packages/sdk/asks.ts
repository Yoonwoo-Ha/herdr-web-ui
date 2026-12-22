import { ASK_REFUSALS, ASKS_PATH, askFault, type Ask, type AskChoice } from "../protocol/ask.ts";
import { assertKnownKeys, isOvisError, OvisError } from "./errors.ts";
import { requestJson, sendSessionChange, type OvisTransport } from "./transport.ts";

interface Request { readonly signal?: AbortSignal | undefined }
export interface AskOptions extends Request {
  /** Your own pane. */
  readonly from: string;
  readonly key: string;
  readonly question: string;
  readonly why?: string | undefined;
  readonly choices: readonly AskChoice[];
}
export interface AsksApi {
  /** Ask the person, as their project's Collie. End your turn after it: the answer arrives as your next message. */
  create(options: AskOptions): Promise<Ask>;
  list(options?: Request & { readonly id?: string | undefined; readonly from?: string | undefined }): Promise<Ask[]>;
  /** Close your own question, for example once the person answered it in words. */
  withdraw(id: string, options: Request & { readonly by: string }): Promise<Ask>;
}

const usage = (message: string) => new OvisError({ kind: "usage", code: "invalid_ask", message });
const filled = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** The host's words are never passed on (fromHttpError), and an agent that reads only a code does not know to ask in its reply. */
const worded = (error: unknown): never => {
  if (isOvisError(error) && Object.hasOwn(ASK_REFUSALS, error.code)) {
    throw new OvisError({ kind: error.kind, code: error.code, message: ASK_REFUSALS[error.code as keyof typeof ASK_REFUSALS], retryable: false, details: error.details, cause: error });
  }
  throw error;
};

export function createAsksApi(transport: OvisTransport, machineId: string): AsksApi {
  const local = () => {
    if (machineId !== "local") throw new OvisError({ kind: "unsupported", code: "ask_remote_unsupported", message: "Connect directly to the PC running the asking agent." });
  };
  return {
    async create(options) {
      local();
      assertKnownKeys({ ...options }, ["from", "key", "question", "why", "choices", "signal"], "asks.create");
      const { from, key, question, why, choices, signal } = options;
      if (!filled(from) || !filled(key)) throw usage("Pass your own pane as from, and a key.");
      const fault = askFault({ question, why, choices });
      if (fault) throw usage(fault);
      return sendSessionChange<Ask>(transport, `${ASKS_PATH}/create`, { from, key, question, why, choices }, signal).catch(worded);
    },
    async list(options = {}) {
      local();
      assertKnownKeys({ ...options }, ["id", "from", "signal"], "asks.list");
      const query = new URLSearchParams(Object.entries({ id: options.id, from: options.from }).filter((entry): entry is [string, string] => entry[1] !== undefined));
      const path = query.size > 0 ? `${ASKS_PATH}?${query}` : ASKS_PATH;
      return (await requestJson<{ asks: Ask[] }>(transport, path, { method: "GET", ...(options.signal && { signal: options.signal }) })).asks;
    },
    async withdraw(id, options) {
      local();
      assertKnownKeys({ ...options }, ["by", "signal"], "asks.withdraw");
      if (!filled(id) || !filled(options.by)) throw usage("Pass the question's id, and your own pane as by.");
      return sendSessionChange<Ask>(transport, `${ASKS_PATH}/withdraw`, { id, by: options.by }, options.signal);
    },
  };
}

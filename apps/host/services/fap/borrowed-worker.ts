import { isAbsolute } from "node:path";
import type { Terminal } from "../../../../packages/hc/hc-api.generated.ts";
import { FAP_WHOLE_THREAD } from "../../../../packages/protocol/fap-terminal.ts";
import { localSdk, nativeEnabled, loadNativeModule, type LocalSdk } from "./native-sdk.ts";

export interface BorrowSelection {
  core_id: string;
  terminal: Terminal;
  harness: "agy" | "codex" | "claude";
  conversation: string;
}

interface Owner {
  inspect(): Promise<BorrowSelection | undefined>;
  dispatch(request: { thread: string; turn_id: string; message: string; signal: AbortSignal; conversation: string; terminal: Terminal }): Promise<string>;
}
type Grant = { thread: string; release(): Promise<{ kind: string; closed?: boolean }> };
type Borrow = (client: LocalSdk, options: { selected: BorrowSelection; permission_preset: "full-access"; requests: "wait"; owner: Owner }) => Promise<Grant>;
interface Modules { open: (cwd: string) => Promise<LocalSdk>; borrow: Borrow }

export class BorrowCleanupError extends Error {
  constructor() { super("Borrowed release unconfirmed"); }
}

async function release(sdk: LocalSdk, grant: Grant | undefined): Promise<void> {
  let confirmed = !grant;
  try {
    if (grant) {
      const result = await grant.release();
      confirmed = result.kind === "ok" && result.closed === true;
    }
  } catch { /* Still close this task's client. */ }
  try { await sdk.close(); }
  catch { confirmed = false; }
  if (!confirmed) throw new BorrowCleanupError();
}

async function load(): Promise<Modules> {
  if (!nativeEnabled()) throw new Error("Native agent SDK disabled");
  const mod = await loadNativeModule("borrow") as { borrowTerminal: Borrow };
  return { open: localSdk, borrow: mod.borrowTerminal };
}

/**
 * One user-approved task gets its own SDK client and grant. Only this client can send.
 * Keep the terminal input behind Ovis's existing conversation-bound submit and cancel.
 */
export async function runBorrowedTask(id: string, prompt: string, owner: Owner, modules?: Modules): Promise<void> {
  const { open, borrow } = modules ?? await load();
  const selected = await owner.inspect();
  const cwd = selected?.terminal.foreground?.cwd ?? selected?.terminal.cwd;
  if (!selected || !cwd || !isAbsolute(cwd)) throw new Error("Cannot confirm the selected terminal");
  const sdk = await open(cwd);
  let grant: Grant | undefined;
  let submitted = false;
  try {
    grant = await borrow(sdk, {
      selected, permission_preset: "full-access", requests: "wait",
      owner: {
        inspect: () => owner.inspect(),
        dispatch: async request => {
          if (submitted || request.signal.aborted || request.thread !== grant?.thread || request.message !== prompt
            || request.conversation !== selected.conversation || request.terminal.address !== selected.terminal.address) {
            throw new Error("Borrowed target changed");
          }
          submitted = true;
          return owner.dispatch(request);
        },
      },
    });
    const { thread } = grant;
    if (!FAP_WHOLE_THREAD.test(thread)) throw new Error("Missing local thread");
    const sent = await sdk.call("thread_send", { thread, message: prompt, idempotency_key: id });
    if (sent.kind !== "ok" || sent["thread"] !== thread || typeof sent["turn_id"] !== "string") throw new Error("Unconfirmed send");
    // A bounded read can end before the turn. Never retry the write.
    const deadline = Date.now() + 60 * 60_000;
    while (Date.now() < deadline) {
      const result = await sdk.call("thread_read", { thread, limit: 1, max_bytes: 1024, wait_ms: 30_000 });
      const turn = result.kind === "ok" && result["turn"];
      if (!turn || typeof turn !== "object" || !("turn_id" in turn) || turn.turn_id !== sent["turn_id"] || !("status" in turn)) break;
      if (turn.status !== "queued" && turn.status !== "running") break;
    }
  } finally { await release(sdk, grant); }
  if (!submitted) throw new Error("No verified handoff");
}

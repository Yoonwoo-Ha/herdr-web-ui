/**
 * A start this server refuses. Its console gets the reason in full, with the paths and the other server it names. The
 * launcher that started it (supervisor.ts, crates/ovis-launcher) is told only a reason of SHOWN_REFUSALS (`start-refused`
 * over its channel): it says it in the app, where every admitted device reads it (shown-failure.ts). For any other, and
 * under a launcher of 0.5.18 or before, which does not know the message, the app says only that the start failed.
 */
import { HC_UPDATE_REQUIRED } from "../../../packages/protocol/hc-version.ts";
import { readByLauncher } from "./launcher-channel.ts";

const MESSAGE = "start-refused";
/** The whole sentences a launcher may be told. One is added here by hand, when it names no path, no address and no other server. */
const SHOWN_REFUSALS: readonly string[] = [HC_UPDATE_REQUIRED];
/** how long the words may take to leave and be read: a launcher that does not read holds no process that is about to end */
const TELL_MS = 1_000;
/** a reason is a sentence or two: anything longer is cut */
const REASON_LIMIT = 600;

/** What the server gave as its reason, or null for any other message. */
export function readStartRefusal(message: unknown): string | null {
  if (typeof message !== "object" || message === null) return null;
  const { type, reason } = message as { type?: unknown; reason?: unknown };
  return type === MESSAGE && typeof reason === "string" && reason.trim() !== "" ? reason.trim().slice(0, REASON_LIMIT) : null;
}

const sentence = (words: string): string => /[.!?]$/.test(words) ? words : `${words}.`;

/** Hands the launcher the reason, as the last thing this server says to it: this process may end after it. */
export async function tellLauncher(reason: string): Promise<void> {
  if (typeof process.send !== "function") return;
  const { promise: told, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, TELL_MS);
  try { process.send({ type: MESSAGE, reason }, undefined, undefined, () => { void readByLauncher().then(resolve); }); }
  catch { resolve(); } // the launcher is gone
  await told;
  clearTimeout(timer);
}

/** Says why this server does not start. `said`: the words the console's line opens with. */
export async function tellRefusal(reason: unknown, said = ""): Promise<void> {
  const words = sentence(reason instanceof Error ? reason.message : String(reason));
  console.error(`${said}${words}`);
  if (SHOWN_REFUSALS.includes(words)) await tellLauncher(words);
}

/** tellRefusal, and the end of this process. */
export async function refuseStart(reason: unknown, said = ""): Promise<never> {
  await tellRefusal(reason, said);
  process.exit(1);
}

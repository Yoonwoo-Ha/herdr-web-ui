import type { RecoveryAction } from "../../packages/protocol/account-devices-api.ts";
import { shortAccount } from "./plugin-cli.ts";

function terminalText(text: string): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g, (char) => {
    const code = char.charCodeAt(0);
    return code < 0x100 ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u${code.toString(16).padStart(4, "0")}`;
  });
}

const SERVER_ID = /^[0-9a-f]{32}$/;

export interface ListingProof {
  readonly server_id: string;
  readonly challenge_id: string;
  readonly proof: string;
}

export function parseListingProof(value: unknown): ListingProof | null {
  if (typeof value !== "object" || value === null) return null;
  const { server_id, challenge_id, proof } = value as { server_id?: unknown; challenge_id?: unknown; proof?: unknown };
  if (typeof server_id !== "string" || !SERVER_ID.test(server_id) || typeof challenge_id !== "string" || typeof proof !== "string") return null;
  return { server_id, challenge_id, proof };
}

export function parseAccountStatusReply(reply: unknown): { readonly account: string | null; readonly members: number; readonly serverId: string | null } | null {
  if (typeof reply !== "object" || reply === null || !("account" in reply) || !("members" in reply)) return null;
  const { account, members, server_id } = reply as { account?: unknown; members?: unknown; server_id?: unknown };
  if (!(typeof account === "string" || account === null) || typeof members !== "number" || !Number.isSafeInteger(members)) return null;
  const serverId = typeof server_id === "string" && SERVER_ID.test(server_id) ? server_id : null;
  return { account, members, serverId };
}

export async function leaveAccountListing(options: {
  readonly account: string;
  readonly service: string | null;
  readonly expectedServerId: string;
  readonly proofFromSocket: () => Promise<unknown>;
  readonly postLeave: (url: string, body: string) => Promise<Response>;
}): Promise<boolean> {
  if (options.service === null) return false;
  try {
    const proof = parseListingProof(await options.proofFromSocket());
    if (proof === null || proof.server_id !== options.expectedServerId) return false;
    const left = await options.postLeave(
      `${options.service}/v1/pcs/${proof.server_id}/leave`,
      JSON.stringify({ server_id: proof.server_id, account: options.account, challenge_id: proof.challenge_id, proof: proof.proof }),
    );
    return left.status === 204;
  } catch {
    return false;
  }
}

export interface LogoutIo {
  out(text: string): void;
  terminal: boolean;
  platform: NodeJS.Platform;
  ask(question: string): Promise<string>;
  send(request: Extract<RecoveryAction, { act: "account_status" | "revoke_all" | "pc_proof" }>, timeoutSeconds?: number): Promise<unknown>;
  /** this PC's name, as `ovis login` lists it */
  label: string;
  /** the PC's account, member count, and optional server id; null when Ovis does not answer */
  account(): Promise<ReturnType<typeof parseAccountStatusReply>>;
  /** takes this PC off `account`'s list at the account service, by its own proof; false where that did not happen */
  leave(account: string, serverId: string): Promise<boolean>;
}

/**
 * `ovis logout`: this PC leaves its Ovis account. The PC's account is cleared only with every row (docs/guide.md,
 * "In a terminal"; apps/host/account/pc-binding.ts), so this is Revoke all, said as leaving the account and asked for with a
 * typed yes at a terminal. Only once that went through is the PC taken off the account's list (`leave`); a service
 * from before that route keeps listing it, and the command says to remove it in the app.
 */
export async function runLogout(io: LogoutIo): Promise<number> {
  if (io.platform === "win32") {
    io.out("On Windows, leave the account in Ovis on this PC: Settings → PCs & devices → Revoke all.\n");
    return 1;
  }
  const state = await io.account();
  if (state === null) {
    io.out("Could not read this PC's account: is Ovis running? Run ovis status.\n");
    return 1;
  }
  if (state.account === null) {
    io.out("This PC is in no Ovis account.\n");
    return 0;
  }
  if (state.serverId === null) {
    io.out("Ovis could not confirm this PC's server ID. Update Ovis on this PC and try again. Nothing was changed.\n");
    return 1;
  }
  if (!io.terminal) {
    io.out("ovis logout asks you to type yes, so it runs only in a terminal on this PC (over ssh, run ssh -t).\n");
    return 1;
  }
  const account = terminalText(shortAccount(state.account));
  io.out(`This PC (${terminalText(io.label)}) is in Ovis account ${account}, with ${state.members} device${state.members === 1 ? "" : "s"} of it.\n`
    + "Leaving cuts off every device that uses this PC: your account's devices, and also every device paired with a code.\n"
    + "Every device this PC knows is revoked (Revoke all), and stays out when this PC joins the account again: each has to sign out and in again, or be paired with ovis pair.\n"
    + "A device of your account that this PC does not know yet can use it once it joins again. To keep one out, remove it from your account.\n");
  if ((await io.ask("Leave the account? Type yes: ")).trim() !== "yes") {
    io.out("Nothing was changed.\n");
    return 1;
  }
  let reply: unknown;
  try { reply = await io.send({ act: "revoke_all", account: state.account, server_id: state.serverId }); } catch {
    io.out("Ovis did not answer on its recovery socket. Is it running on this PC, as this user, with recovery turned on?\n");
    return 1;
  }
  const answer = reply as { revoked?: unknown; closed?: unknown; error?: unknown } | null;
  if (typeof answer?.error === "string") { io.out(`Could not leave the account: ${terminalText(answer.error)}\n`); return 1; }
  if (typeof answer?.revoked !== "number") { io.out("Ovis did not return a recovery result.\n"); return 1; }
  const unlisted = await io.leave(state.account, state.serverId);
  io.out([
    `This PC left Ovis account ${account}. ${answer.revoked} device${answer.revoked === 1 ? " was" : "s were"} revoked.`,
    unlisted ? "Taken off your account's list of PCs." : "Your account may still list this PC: remove it in the Ovis app (Settings → PCs & devices → Manage account).",
    ...(typeof answer.closed === "string" ? [`No device gets in here yet. ${terminalText(answer.closed)}`] : []),
    "To join again: ovis login",
    ...(answer.revoked > 0 || state.members > 0 ? ["The devices revoked here stay out after that. On each, sign out of your Ovis account and in again, or pair it with a code from ovis pair."] : []),
    "",
  ].join("\n"));
  return 0;
}

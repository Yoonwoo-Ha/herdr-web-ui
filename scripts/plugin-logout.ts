import { shortAccount } from "./plugin-cli.ts";

function terminalText(text: string): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g, (char) => {
    const code = char.charCodeAt(0);
    return code < 0x100 ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u${code.toString(16).padStart(4, "0")}`;
  });
}

export interface LogoutIo {
  out(text: string): void;
  terminal: boolean;
  platform: NodeJS.Platform;
  ask(question: string): Promise<string>;
  send(request: { act: "account_status" | "revoke_all" }, timeoutSeconds?: number): Promise<unknown>;
  /** this PC's name, as `ovis login` lists it */
  label: string;
  /** the PC's account and its member count; null when Ovis does not answer */
  account(): Promise<{ readonly account: string | null; readonly members: number } | null>;
  /** takes this PC off `account`'s list at the account service, by its own proof; false where that did not happen */
  leave(account: string): Promise<boolean>;
}

/**
 * `ovis logout`: this PC leaves its Ovis account. The PC's account is cleared only with every row (docs/account.md,
 * "Revoke all"; server/account/pc-binding.ts), so this is Revoke all, said as leaving the account and asked for with a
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
  if (!io.terminal) {
    io.out("ovis logout asks you to type yes, so it runs only in a terminal on this PC (over ssh, run ssh -t).\n");
    return 1;
  }
  io.out(`This PC (${terminalText(io.label)}) is in Ovis account ${terminalText(shortAccount(state.account))}, with ${state.members} device${state.members === 1 ? "" : "s"} of it.\n`
    + "Leaving cuts off every device that uses this PC: your account's devices, and also every device paired with a code.\n"
    + "All of them are revoked (Revoke all) and must be paired again with ovis login or ovis pair.\n");
  if ((await io.ask("Leave the account? Type yes: ")).trim() !== "yes") {
    io.out("Nothing was changed.\n");
    return 1;
  }
  let reply: unknown;
  try { reply = await io.send({ act: "revoke_all" }); } catch {
    io.out("Ovis did not answer on its recovery socket. Is it running on this PC, as this user, with recovery turned on?\n");
    return 1;
  }
  const answer = reply as { revoked?: unknown; error?: unknown } | null;
  if (typeof answer?.error === "string") { io.out(`Could not leave the account: ${terminalText(answer.error)}\n`); return 1; }
  if (typeof answer?.revoked !== "number") { io.out("Ovis did not return a recovery result.\n"); return 1; }
  const unlisted = await io.leave(state.account);
  io.out([
    `Left. This PC is in no account; ${answer.revoked} device${answer.revoked === 1 ? " was" : "s were"} revoked.`,
    unlisted ? "Taken off your account's list of PCs." : "Your account may still list this PC: remove it in the Ovis app (Settings → PCs & devices → Manage account).",
    "To join again: ovis login",
    "",
  ].join("\n"));
  return 0;
}

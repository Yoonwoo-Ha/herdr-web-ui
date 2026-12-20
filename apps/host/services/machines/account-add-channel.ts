/**
 * The adding PC's only use of another PC's recovery socket, reached over SSH for an account add (docs/account.md,
 * "Adding a PC over SSH"). That socket answers every recovery act of its owner (admit, lift, remove, revoke_all...) with
 * no terminal confirm, so nothing else may ever be sent on it: `sendAccountAddAct` is the one function that writes to
 * it and allows exactly two requests, and the forward is closed once take answers, on any error, and after
 * ACCOUNT_ADD_FORWARD_MS at most.
 */
import { accountAddRelay, type AccountAddRelay, type AccountAddTarget } from "../../../../packages/protocol/machines.ts";
import { askRecoverySocket } from "../../account/recovery.ts";
import { MachineActionRequired } from "./machine-setup.ts";
import { ACCOUNT_ADD_OLD_OVIS, AccountAddError, accountAddTarget, type JobState, type Runtime } from "./machines-parts.ts";
import type { SshConnection } from "./ssh.ts";

export type AccountAddRequest =
  | { readonly act: "account_add_inspect" }
  | { readonly act: "account_add_take"; readonly account: string; readonly server_id: string };

/** an account service admission lasts ten minutes: a forward kept for an add is closed by then whatever happens */
export const ACCOUNT_ADD_FORWARD_MS = 10 * 60_000;

/**
 * Where that PC's recovery socket is reached: forwarded to `local` over a multiplexed connection (Linux, macOS), or at
 * `remote` on an ssh of its own for each request (Windows, whose ssh shares no connection: SshConnection.askSocket).
 */
export type AccountAddSocket = { readonly local: string } | { readonly ssh: SshConnection; readonly remote: string };

/** Sends one of the two account-add requests, and nothing else, to that PC's recovery socket. */
export async function sendAccountAddAct(socket: AccountAddSocket, request: AccountAddRequest): Promise<unknown> {
  const fields = Object.keys(request).sort().join(",");
  const allowed = (request.act === "account_add_inspect" && fields === "act")
    || (request.act === "account_add_take" && fields === "account,act,server_id" && typeof request.account === "string" && typeof request.server_id === "string");
  if (!allowed) throw new Error("Only an account add's inspect and take go on another PC's recovery socket");
  return "local" in socket ? await askRecoverySocket(socket.local, request) : JSON.parse(await socket.ssh.askSocket(socket.remote, JSON.stringify(request))) as unknown;
}

/** One account add's forward: inspect, then take once; closed after the take, on any error, or when its time is up. */
export class AccountAddChannel {
  #open = true;
  readonly #timer: ReturnType<typeof setTimeout>;
  private constructor(private readonly ssh: SshConnection, private readonly socket: AccountAddSocket) {
    this.#timer = setTimeout(() => { void this.close(); }, ACCOUNT_ADD_FORWARD_MS);
    this.#timer.unref?.();
  }

  static async open(ssh: SshConnection, remoteSocket: string): Promise<AccountAddChannel> {
    return new AccountAddChannel(ssh, ssh.multiplexed ? { local: await ssh.forwardSocket(remoteSocket) } : { ssh, remote: remoteSocket });
  }

  get open(): boolean { return this.#open && this.ssh.connected(); }

  async inspect(): Promise<unknown> {
    return await this.#send({ act: "account_add_inspect" }, false);
  }

  async take(account: string, serverId: string): Promise<unknown> {
    return await this.#send({ act: "account_add_take", account, server_id: serverId }, true);
  }

  async close(): Promise<void> {
    if (!this.#open) return;
    this.#open = false;
    clearTimeout(this.#timer);
    if (!("local" in this.socket)) return;
    await this.ssh.closeSocketForward(this.socket.local).catch((error: unknown) => {
      console.warn("Ovis: an account add's forward did not close cleanly", error instanceof Error ? error.message : error);
    });
  }

  async #send(request: AccountAddRequest, last: boolean): Promise<unknown> {
    if (!this.#open) throw new Error("This account add's connection to that PC is closed");
    try {
      const answer = await sendAccountAddAct(this.socket, request);
      if (last || (answer !== null && typeof answer === "object" && "error" in answer)) await this.close();
      return answer;
    } catch (error) {
      await this.close();
      throw error;
    }
  }
}

/**
 * Reads, over this job's connection, what the PC's own Ovis says of itself for an account add (its owner's recovery
 * socket, forwarded into this connection's private folder): its public relay fields, checked here, and its account.
 */
export async function inspectForAccount(job: JobState, ssh: SshConnection, generation: number): Promise<AccountAddTarget> {
  const remote = job.accountAdd?.remoteSocket;
  if (remote === undefined) throw new MachineActionRequired(ACCOUNT_ADD_OLD_OVIS, "setup");
  const channel = job.accountAdd!.channel = await AccountAddChannel.open(ssh, remote);
  const answer = await channel.inspect() as Record<string, unknown> | null;
  if (answer !== null && typeof answer === "object" && typeof answer.error === "string") throw new MachineActionRequired(answer.error, "setup");
  const fields = accountAddTarget(answer);
  if (fields === null) throw new MachineActionRequired("That PC's Ovis answered with something this app cannot use. Update Ovis there, then try again.", "setup");
  job.accountAdd!.reached = { channel, ssh, generation, serverId: fields.server_id };
  return fields;
}

/**
 * The account the PC a take got no answer from says it is in, asked once on a forward of its own over the same
 * connection: undefined when it cannot be asked or does not answer for the PC the add reached.
 */
async function inspectAgain(job: JobState, reached: { ssh: SshConnection; serverId: string }): Promise<string | null | undefined> {
  const remote = job.accountAdd?.remoteSocket;
  if (remote === undefined || !reached.ssh.connected()) return undefined;
  let channel: AccountAddChannel | undefined;
  try {
    channel = await AccountAddChannel.open(reached.ssh, remote);
    const fields = accountAddTarget(await channel.inspect());
    return fields !== null && fields.server_id === reached.serverId ? fields.account : undefined;
  } catch { return undefined; }
  finally { await channel?.close(); }
}

/**
 * The take of an account add (POST /api/account/ssh-add): tells the PC that job reached the account to join, `account`,
 * which the caller derives from this PC's own binding. Only while the job's connection stands, its PC has not
 * reconnected since, and the PC it answered for is `serverId`. The PC takes the admission on its own proof, turns its
 * relay on and answers with it (`relay`: null where its Ovis did not say).
 */
export async function accountTake(
  jobs: Pick<Map<string, JobState>, "get">,
  machines: Pick<Map<string, Runtime>, "get">,
  jobId: string,
  serverId: string,
  account: string,
): Promise<{ account: string; relay: AccountAddRelay | null; unanswered?: true }> {
  const job = jobs.get(jobId);
  const reached = job?.accountAdd?.reached;
  if (!job || !reached || job.public.phase !== "connected") throw new AccountAddError("job_not_found", "No add over SSH of that PC is waiting here. Connect to it again.");
  if (reached.serverId !== serverId) throw new AccountAddError("identity_changed", "That PC is not the one this add reached. Connect to it again.");
  const runtime = machines.get(job.public.machine_id);
  if (!runtime || runtime.ssh !== reached.ssh || runtime.generation !== reached.generation || !reached.channel.open) {
    await reached.channel.close();
    throw new AccountAddError("disconnected", "The SSH connection to that PC ended. Connect to it again.");
  }
  // one take per inspect: the channel closes the forward once it answers, whatever it answers, but a `waiting`
  let answer: Record<string, unknown> | null;
  try { answer = await reached.channel.take(account, serverId) as Record<string, unknown> | null; }
  catch {
    // the take may have gone out and its answer been lost (the forward or the connection dropped while that PC waited
    // for its relay): it may be bound, so this PC asks it once more which account it is in, and never says "not added"
    // on a take that got no answer
    const seen = await inspectAgain(job, reached);
    if (seen === account) return { account, relay: null, unanswered: true };
    if (seen === undefined) throw new AccountAddError("take_unanswered", "It may have been added. Connect again to check.");
    throw new AccountAddError("refused", "That PC did not take the account");
  }
  if (answer !== null && typeof answer === "object" && typeof answer.error === "string") {
    throw new AccountAddError(typeof answer.code === "string" ? answer.code : "refused", answer.error);
  }
  if (answer === null || typeof answer !== "object" || answer.account !== account) throw new AccountAddError("account_mismatch", "That PC answered for another account");
  return { account, relay: accountAddRelay(answer.relay) };
}

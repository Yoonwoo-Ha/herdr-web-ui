import { isAccountId } from "../../shared/pc-invite.ts";
import { isSignInMethod } from "../../shared/account-devices-api.ts";
import { ACCOUNT_ENROLL_MAX, ACCOUNT_RECORDS_MAX, isAccountKeyEncoding } from "../../shared/account-records.ts";
import type { AccountAddRelay, AccountAddTaken } from "../../shared/machines.ts";
import type { Access } from "../access.ts";
import type { ServerContext } from "../dispatch.ts";
import { isJsonObject, jsonResponse, readJsonObject, setRequestRoute } from "../http.ts";
import { sameOrigin } from "../machine-security.ts";
import { refuseBlock } from "./block-receipt.ts";
import { parseIntroducedPcs } from "./introductions.ts";
import { ACCOUNT_HELD_MAX } from "./holds.ts";
import { AccountAddError } from "../machines.ts";
import { notePressAsk, pressOnce, waitingForAdd } from "./one-press.ts";
import { applyAccountRecords, applyLink, type LinkRefusal, type RecordOutcome } from "./records.ts";

const LINK_STATUS: Record<LinkRefusal, number> = {
  record_invalid: 400, signature_invalid: 400, account_mismatch: 409, signer_not_member: 403,
  tombstoned: 409, link_not_owner: 403, key_in_use: 409, account_unavailable: 503, enrolling: 409, removal_pending: 409,
  link_required: 403, unverified_device: 403, pairing_ended: 409, older_device: 403, closed: 409,
  replacement_needs_app: 409,
};

/**
 * /api/account/* (docs/account.md, "PC API"): drive access only, directly or through the relay,
 * and the app's own mutation guard for changes.
 */
export async function handleAccountRequest(request: Request, pathname: string, context: ServerContext, access: Access): Promise<Response> {
  const reply = (body: unknown, status = 200) => jsonResponse(body, status, { "cache-control": "no-store" });
  const fail = (code: string, message: string, status: number) => reply({ error: { code, message } }, status);
  const devices = context.services.devices;
  const peer = context.peer;
  // a device that waits to link (it paired with a code made for a PC in no account; docs/account.md, "Who may admit
  // a device") makes two calls here: it reads its own status, and sends its link
  const waiting = peer.kind === "relay" && peer.device.provisional === true ? peer.device.id : null;
  // the one route a watching device may use: its own introduction, over its own session
  if (pathname === "/api/account/introduction" && request.method === "GET") {
    setRequestRoute(pathname);
    const pcs = peer.kind === "relay" ? context.services.accountIntroductions.get(peer.key) : null;
    return pcs ? reply({ pcs }) : fail("introduction_none", "No introduction waits for this device", 404);
  }
  if (waiting !== null && pathname === "/api/account/status" && request.method === "GET") {
    setRequestRoute(pathname);
    // this one body, whatever else the PC holds: it names no account, and no mailbox is read for it (`fresh` is
    // ignored). The read is a moment the device's time is judged at
    if (!devices.provisionalStands(waiting)) return fail("link_required", "This device did not link itself into an account in time. Pair it again.", 403);
    return reply({ account: null, members: 0, unlinked: [waiting], own_word: [], removals: [], adds: [], blocked: [], enrolling: false, blocked_all: false, mailbox: { last_pull_at: null, error: null } });
  }
  const ownLink = waiting !== null && pathname === "/api/account/link" && request.method === "POST";
  if (!ownLink && (access.level !== "full" || access.role !== "drive")) return fail("read_only", "this device can only watch", 403);
  if (pathname === "/api/account/move" && request.method === "GET") {
    setRequestRoute(pathname);
    const move = context.services.accountMove;
    return move === null || !devices.opensAll() ? fail("not_found", "Unknown account action", 404)
      : reply(move.status());
  }
  if (pathname === "/api/account/status" && request.method === "GET") {
    setRequestRoute(pathname);
    const mailbox = context.services.accountMailbox;
    // a client about to enroll another PC reads this one's removals after its mailbox, so one waiting there counts too
    const fresh = new URL(request.url).searchParams.get("fresh") === "1" ? await mailbox.freshen() : undefined;
    const blocked = [...new Set([...devices.tombstoneKeys(), ...mailbox.waitingRemoveKeys()])];
    // how the owner who named this PC's account signed in to it: a page signed in to another account says which way leads here
    const naming = context.services.relay.savedRelayNaming();
    const named = devices.account() !== null && devices.account() === naming?.account ? naming.provider : null;
    return reply({
      account: devices.account(), ...(named === null ? {} : { account_provider: named }), ...(devices.accountPolicyActive() ? { pc_add_from_account: devices.accountError === null ? true : "unavailable" } : {}),
      // a PC its account stopped listing: a device sends it no link, and an add at the PC brings it back (docs/account.md)
      ...(devices.addAtPcRequired() ? { pc_add_required: true } : {}),
      // its account no longer exists (deleted, or folded into another): its own window signed in to an account moves it there
      ...(mailbox.accountGone() ? { account_gone: true } : {}),
      ...devices.accountRows(), removals: devices.accountRemovals(), adds: devices.accountAdds(), blocked,
      enrolling: false, blocked_all: mailbox.holdsEveryAdd(), ...(fresh === undefined ? {} : { fresh }), mailbox: { last_pull_at: mailbox.lastPullAt, error: mailbox.error },
      // a yes or no only, never the account asked for: the account is named here once this PC is in it
      waiting_for_add: waitingForAdd(devices),
    });
  }
  if (request.method === "GET") return fail("not_found", "Unknown account action", 404);
  if (request.method !== "POST") return fail("method_not_allowed", "use POST", 405);
  if (!sameOrigin(request) || request.headers.get("x-herdr-machine") !== "1") return fail("invalid_origin", "Manage the account from this app", 403);
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const serverId = peer.kind === "relay" ? peer.serverId : context.services.relay.currentIdentity()?.server_id ?? null;
  switch (pathname) {
    case "/api/account/relay-account": {
      setRequestRoute(pathname);
      // the account this PC asks its relay pass under (docs/relay.md, "Relay pass"): named over a direct
      // connection with drive access (the PC's own screen, after listing it), or through the relay only by a
      // member of this PC's own account
      const account = body.account;
      // null forgets the one named, over a direct connection only and only on a PC in no account (`ovis join` that ended
      // unbound puts back what it found): a PC bound to an account keeps the name its pass is asked under
      if (account === null && peer.kind !== "relay") {
        if (devices.account() !== null) return fail("in_account", "This PC is in an account: its name stays", 409);
        context.services.relay.clearRelayAccount();
        return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
      }
      if (typeof account !== "string") return fail("invalid_account", "Name the account", 400);
      if (peer.kind === "relay" && !(devices.isAccountApproverSession(peer.device.id, peer.key) && devices.account() === account)) return fail("account_required", "Name this PC's account from a device linked to it", 403);
      // how the namer signed in to it, when it says: anything else is no word on it, as from an Ovis that sends none
      if (!context.services.relay.setRelayAccount(account, isSignInMethod(body.provider) ? body.provider : undefined)) return fail("invalid_account", "Name the account", 400);
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    }
    case "/api/account/pc-proof": {
      setRequestRoute(pathname);
      // this PC's own window or CLI alone (dispatch.ts ownWindow): the proof lists the PC again after its leave
      try { return reply(await context.services.accountMailbox.listingProof()); }
      catch (error) { return fail("account_unavailable", error instanceof Error ? error.message : String(error), 503); }
    }
    case "/api/account/move": {
      setRequestRoute(pathname);
      const move = context.services.accountMove;
      if (move === null || !devices.opensAll()) return fail("not_found", "Unknown account action", 404);
      if (peer.kind === "relay") return fail("owner_only", "Move this PC from its own window.", 403);
      const { into, stage, provider, from } = body;
      if (typeof into !== "string" || !isAccountId(into) || (stage !== undefined && stage !== "prepare" && stage !== "cancel")
        || (provider !== undefined && !isSignInMethod(provider)) || (from !== undefined && (typeof from !== "string" || !isAccountId(from)))) return fail("invalid_move", "Name the destination account and the move step", 400);
      const answer = await move.order({ into, ...(stage === undefined ? {} : { stage }), ...(provider === undefined ? {} : { provider }), ...(from === undefined ? {} : { from }) });
      if ("error" in answer) return fail(answer.error.code, answer.error.message, answer.status);
      return reply(answer, answer.state === "pending" ? 202 : 200);
    }
    case "/api/account/one-press": {
      if (!devices.opensAll()) return fail("not_found", "Unknown account action", 404);
      setRequestRoute(pathname);
      // only the PC's owner here names the account it joins: never a device through the relay (security-triage, t13r)
      if (peer.kind === "relay") return fail("owner_only", "Add this PC to your account on this PC itself.", 403);
      const account = body.account;
      if (typeof account !== "string") return fail("invalid_account", "Name the account", 400);
      const pressed = await pressOnce(context.services, account);
      notePressAsk(devices, pressed);
      return "refused" in pressed ? fail(pressed.refused.code, pressed.refused.message, pressed.refused.status) : reply(pressed);
    }
    case "/api/account/ssh-add": {
      if (!devices.opensAll()) return fail("not_found", "Unknown account action", 404);
      setRequestRoute(pathname);
      // only this PC's owner here vouches for another PC with this PC's account (dispatch.ts ownWindow refuses the rest)
      if (peer.kind === "relay") return fail("owner_only", "Add another PC to your account from this PC itself.", 403);
      // the account comes from this PC's own binding, never from the request
      const account = devices.account();
      if (account === null || devices.accountError !== null) return fail("not_in_account", "Add another PC to your account from a PC that is in it.", 409);
      const { job_id: jobId, server_id: target } = body;
      if (typeof jobId !== "string" || typeof target !== "string") return fail("invalid_body", "Name the setup job and the PC it reached", 400);
      if (target === context.services.relay.currentIdentity()?.server_id) return fail("self", "That is this PC.", 409);
      const machines = context.services.core.machines;
      if (!machines) return fail("not_found", "This PC adds no other PCs", 404);
      // that PC waits up to ADDED_RELAY_ONLINE_MS for its relay after its press: more than the default budget of an API call
      context.timeout(request, 120);
      let taken: { account: string; relay: AccountAddRelay | null; unanswered?: true };
      try {
        taken = await machines.accountTake(jobId, target, account);
      } catch (error) {
        if (!(error instanceof AccountAddError)) throw error;
        return fail(error.code, error.message, error.code === "job_not_found" ? 404 : 409);
      }
      // this PC left or changed its account while that PC took it: that PC is in the account named then, and says so
      if (devices.account() !== taken.account) return fail("account_changed", "This PC's account changed while the other PC was being added.", 409);
      return reply({ account: taken.account, server_id: target, relay: taken.relay, ...(taken.unanswered ? { unanswered: true as const } : {}) } satisfies AccountAddTaken);
    }
    case "/api/account/introduce": {
      setRequestRoute(pathname);
      if (peer.kind !== "relay" || !devices.isAccountApproverSession(peer.device.id, peer.key)) return fail("account_required", "Introduce devices from a device linked to the account", 403);
      if (typeof body.key !== "string" || !devices.wasAddedByMember(body.key)) return fail("introduction_unknown_key", "No account member added that device here", 404);
      const pcs = parseIntroducedPcs(body.pcs);
      if (!pcs) return fail("introduction_invalid", "List at most 32 PCs, each with a server_id its key derives", 400);
      context.services.accountIntroductions.set(body.key, pcs);
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    }
    case "/api/account/link": {
      setRequestRoute(pathname);
      // a link proves the key of the row whose session sends it, and only the relay carries a row's key
      if (peer.kind !== "relay") return fail("link_not_owner", "Link a device from its own connection through the relay", 403);
      // what stood when the link arrived, before its signature is checked: its checks are held to it. A row that
      // waits to link sends five links, whatever each is answered; the next turned it away
      const arrival = devices.linkArrived(peer.device.id, peer.device.provisional === true);
      if (arrival === null) return fail("link_required", "The link was refused: link_required", LINK_STATUS.link_required);
      const linked = await applyLink(devices, body.record, { deviceId: peer.device.id, serverId: peer.serverId, sessionKey: peer.key, sessionId: peer.sessionId }, arrival, {
        gates: context.services.accountMailbox.gates(),
        setUpFor: () => context.services.relay.savedRelayAccount(),
        vouch: (account, key, firstLink) => context.services.accountMailbox.vouch(account, key, firstLink),
      });
      if ("refused" in linked) {
        const refused = fail(linked.refused, linked.message ?? `The link was refused: ${linked.refused}`, LINK_STATUS[linked.refused]);
        // when the PC may ask the account service again: the device sends the same link after it
        if (linked.retryAfter !== undefined) refused.headers.set("retry-after", String(linked.retryAfter));
        return refused;
      }
      return reply({ device: linked.device });
    }
    case "/api/account/records": {
      setRequestRoute(pathname);
      const records = body.records;
      if (!Array.isArray(records) || records.length > ACCOUNT_RECORDS_MAX) return fail("record_invalid", `Send at most ${ACCOUNT_RECORDS_MAX} records`, 400);
      const mailbox = context.services.accountMailbox;
      const gates = mailbox.gates();
      const remaining: unknown[] = [];
      const receipts = [];
      for (const record of records) {
        if (isJsonObject(record) && record.kind === "block") receipts.push(refuseBlock(record));
        else remaining.push(record);
      }
      const member = peer.kind === "relay" && devices.isAccountApproverSession(peer.device.id, peer.key);
      const results = await applyAccountRecords(devices, remaining, serverId, Date.now(), gates, member ? (record) => mailbox.wait(record) : undefined);
      return reply({ results, ...(receipts.length > 0 ? { receipts } : {}) });
    }
    case "/api/account/enroll": {
      setRequestRoute(pathname);
      const { records, held, held_full: heldFull, last } = body;
      if (!Array.isArray(records) || records.length > ACCOUNT_ENROLL_MAX) return fail("record_invalid", `Send at most ${ACCOUNT_ENROLL_MAX} records`, 400);
      if ((last !== undefined && typeof last !== "boolean") || (heldFull !== undefined && typeof heldFull !== "boolean")) return fail("record_invalid", "last and held_full are true or false", 400);
      if (held !== undefined && (!Array.isArray(held) || held.length > ACCOUNT_HELD_MAX || !held.every(isAccountKeyEncoding))) return fail("record_invalid", `Hold at most ${ACCOUNT_HELD_MAX} account keys`, 400);
      if (peer.kind !== "relay" || !peer.key || typeof body.account !== "string" || devices.account() !== body.account
        || devices.relayKeyOf(peer.device.id) !== peer.key || !devices.isMemberOf(peer.device.id, body.account)) {
        return fail("account_required", "Link this device to the account on this PC first", 403);
      }
      const mailbox = context.services.accountMailbox;
      // The shell lists a newly linked PC before this request. Its initial snapshot can now commit.
      if (!devices.isAccountApproverSession(peer.device.id, peer.key) && !context.services.accountRows?.account?.()) await mailbox.readSnapshot();
      if (!devices.isAccountApproverSession(peer.device.id, peer.key)) return fail("account_required", "Link this device to the account on this PC first", 403);
      const results: RecordOutcome[] = [];
      for (let offset = 0; offset < records.length; offset += ACCOUNT_RECORDS_MAX) {
        results.push(...await applyAccountRecords(devices, records.slice(offset, offset + ACCOUNT_RECORDS_MAX), serverId, Date.now(), mailbox.gates(), record => mailbox.wait(record)));
      }
      return reply({ results });
    }
    default: return fail("not_found", "Unknown account action", 404);
  }
}

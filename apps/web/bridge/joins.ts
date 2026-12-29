import { indexedAccountService } from "../../../packages/account/service.ts";
import { AccountServiceError, type DirectoryPc, listingChanged } from "../../../packages/account/service-wire.ts";
import { type AccountSession, indexedAccountStore } from "../../../packages/account/store.ts";
import { ACCOUNT_OS_NAMES, accountLabel } from "../../../packages/protocol/account-asker.ts";
import type { Answered, Joining } from "../client/way.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "./lib/account/myPcs.ts";
import { addableUntil, pcNoticeClosed, unconfirmedPcNoticeKey } from "./lib/account/newPcNotice.ts";
import { until } from "./shown.ts";

/** So long the account's service may take to answer. */
const PATIENCE_MS = 15_000;
/** When the PCs of the account are read again after one was added. */
const TAKES_MS = [0, 5_000, 15_000, 40_000, 90_000];
const patience = (): AbortSignal => AbortSignal.timeout(PATIENCE_MS);
/** Whether a sign-in may add a PC, which it is asked once: one that was made with a code may not. */
const own = new Map<string, boolean>();

/** Why the service did not do it: its own word for it, and never what it says beside that. */
function whyNot(error: unknown): Answered {
  if (listingChanged(error)) return "changed";
  switch (error instanceof AccountServiceError ? error.code : "") {
    case "unknown_pc": return "changed";
    case "listing_expired": return "expired";
    case "session_not_fresh": case "reauth_required": return "old_sign_in";
    case "own_sign_in_required": return "other_sign_in";
    case "pc_add_cap": return "too_many";
    case "two_step_required": return "two_step";
    default: return "failed";
  }
}

/** Who is signed in to the account on this device, as `Joining.as` names them. */
export async function signedInAs(): Promise<string | null> { const session = await indexedAccountStore.get("session"); return session ? asOf(session) : null; }
export const asOf = ({ account, sign_in_id }: Pick<AccountSession, "account" | "sign_in_id">): string => `${account} ${sign_in_id}`;

type Listed = DirectoryPc & { readonly listing_id: string };
/** The PCs that wait to be added to the account somebody is signed in to here: not those whose time ran out, nor those that were put away on this device, also in the earlier screens. */
export async function joins(all = indexedAccountService): Promise<readonly Joining[]> {
  const session = await all.session();
  if (!session) return [];
  // what is answered later is answered for this sign-in, and not for one that came after it
  const service = all.forSignIn(session), as = asOf(session);
  if (!own.has(as)) own.set(as, await service.ownSignIn(patience()));
  const waiting = own.get(as) ? await service.listUnconfirmedPcs(patience()) : [];
  const idOf = (pc: DirectoryPc): string => unconfirmedPcNoticeKey(session.account, pc);
  /** Whether the service lists it still as it was shown: a yes may name no listing, and another one may have taken its place. */
  const stands = async (pc: DirectoryPc): Promise<boolean> => (await service.listUnconfirmedPcs(patience())).some((now) => idOf(now) === idOf(pc));
  const add = async (pc: Listed): Promise<Answered> => {
    if (Date.now() > addableUntil(pc)) return "expired";
    try {
      if (!await stands(pc)) return "changed";
      await service.admitPc(pc.server_id, patience(), pc.listing_id);
      // the PC takes it at its own next look, and tells nobody here
      for (const ms of TAKES_MS) setTimeout(() => dispatchEvent(new Event(ACCOUNT_PCS_CHANGED_EVENT)), ms);
      return "done";
    } catch (error) {
      const why = whyNot(error);
      // a proof is made for one listing: where that was replaced meanwhile it is refused as if the sign-in were too old
      return why === "old_sign_in" && !await stands(pc).catch(() => true) ? "changed" : why;
    }
  };
  const refuse = async (pc: Listed): Promise<Answered> => {
    try {
      // it takes no signal of its own, and a no that hangs would hold every other answer back
      await until(service.deletePc(pc.server_id, pc.listing_id), patience());
      return "done";
    } catch (error) { return whyNot(error); }
  };
  // without an id of its request a no could take away another one, so nothing is asked about it
  return waiting.filter((pc): pc is Listed => typeof pc.listing_id === "string" && Date.now() <= addableUntil(pc)).flatMap((pc) => {
    const id = idOf(pc), { os = null, country = null, city = null } = pc.asking ?? {};
    return pcNoticeClosed(id) ? [] : [{ id, as, name: accountLabel(pc.label), os: os && ACCOUNT_OS_NAMES[os], country, city, at: Date.parse(pc.added_at), until: addableUntil(pc), add: () => add(pc), refuse: () => refuse(pc) }];
  });
}

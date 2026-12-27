import { indexedAccountService } from "../../packages/account/service.ts";
import { accountLabel } from "../../packages/protocol/account-asker.ts";
import type { Way } from "../client/way.ts";
import { addableUntil, pcNoticeClosed, unconfirmedPcNoticeKey } from "../../apps/web/src/lib/account/newPcNotice.ts";

/** So long the account's service may take to answer. */
const PATIENCE_MS = 15_000;
/** Whether a sign-in may add a PC, which it is asked once: one that was made with a code may not. */
const own = new Map<string, boolean>();

/** The PCs that today's screens offer to add (components/UnconfirmedPcNotices.tsx): not those whose time ran out, which are listed there still, nor those that were put away there or here. */
export const joins: NonNullable<Way["joins"]> = async () => {
  const session = await indexedAccountService.session();
  if (!session) return [];
  const service = indexedAccountService.forSignIn(session), key = `${session.account} ${session.sign_in_id}`, signal = AbortSignal.timeout(PATIENCE_MS);
  if (!own.has(key)) own.set(key, await service.ownSignIn(signal));
  const waiting = own.get(key) ? await service.listUnconfirmedPcs(signal) : [], now = Date.now();
  return waiting.filter((pc) => now <= addableUntil(pc)).flatMap((pc) => { const id = unconfirmedPcNoticeKey(session.account, pc); return pcNoticeClosed(id) ? [] : [{ id, name: accountLabel(pc.label) }]; });
};

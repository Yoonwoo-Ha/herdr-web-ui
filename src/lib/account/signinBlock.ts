import { parseBlockReceipt } from "../../../shared/account-devices-api.ts";
import { machinePath, type Machine } from "../../../shared/machines.ts";
import { apiFetch } from "../api-request-id.ts";
import type { MachineSessionRegistry } from "../machineSession.ts";
import type { DeviceSignin } from "./deviceSignins.ts";
import { sendBlocks, signDeviceBlock, type BlockSend } from "./fleet-block.ts";
import { recordsOnPc } from "./noticeAnswer.ts";
import { indexedAccountService, SignedOutError } from "./service.ts";
import { indexedAccountStore, type AccountSession, type SignInKey } from "./store.ts";
import { keepUnsent, postKept, unsentBlocks, type Delivered } from "./unsentBlocks.ts";

export interface ConnectedFleet { machines: readonly Machine[]; machineSessions: MachineSessionRegistry }

export function canBlockSignin(row: DeviceSignin, own: SignInKey | undefined, session: AccountSession): own is SignInKey & { no: number } {
  return !row.revoked && own !== undefined && own.no !== null && own.account === session.account && own.sign_in_id === session.sign_in_id &&
    own.no < row.no && own.key.public_spki !== row.key;
}

/**
 * No notice PC: deliver the same durable block through the account and every connected PC's records route.
 * `refusedBy`: the PCs whose route answered this block with a refusal (the PC judges by its own admission order): the
 * device may still use them, so the card says so. A routed answer never counts as that PC's confirmation (T60).
 */
export async function blockSignin(row: DeviceSignin, session: AccountSession, fleet?: ConnectedFleet): Promise<{ delivery: Delivered | "retry"; id: string; refusedBy: readonly string[] }> {
  const own = await indexedAccountStore.get("signin_key");
  if (!canBlockSignin(row, own, session)) throw new SignedOutError();
  const pending = await unsentBlocks(indexedAccountStore, session);
  const entry = pending.find(entry => entry.records.some(record => record.target === row.key && record.signer === own.key.public_spki));
  const kept = entry?.records.find(record => record.target === row.key && record.signer === own.key.public_spki);
  if (kept && entry?.refused) return { delivery: "refused", id: kept.id, refusedBy: [] };
  const block = kept ?? await signDeviceBlock({ account: session.account, key: row.key, no: row.no }, { ...own.key, no: own.no });
  if (!await keepUnsent(indexedAccountStore, session, [block])) throw new SignedOutError();
  const routes = new Map<string, BlockSend>();
  const refusedBy = new Set<string>();
  for (const pc of fleet?.machines ?? []) {
    if (!fleet?.machineSessions.peek(pc.id)?.socket.accountOpensAll()) continue;
    routes.set(pc.id, async blocks => {
      const receipts = await recordsOnPc((path, body) => apiFetch(machinePath(pc.id, path.slice(5)), {
        method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
      }), blocks);
      for (const answer of receipts) {
        try { if (parseBlockReceipt(answer).id === block.id && parseBlockReceipt(answer).outcome === "refused") refusedBy.add(pc.name); } catch { /* not a receipt for this block */ }
      }
      return receipts;
    });
  }
  const bound = indexedAccountService.forSignIn(session);
  let delivery: Delivered | "retry" = "retry";
  await sendBlocks([block], { pcs: new Map(), relayed: routes, service: async records => {
    delivery = await postKept(indexedAccountStore, session, records, record => bound.postSafetyRecord(record));
  } });
  return { delivery, id: block.id, refusedBy: [...refusedBy] };
}

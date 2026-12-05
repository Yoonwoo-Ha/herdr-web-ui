import type { BlockReceipt } from "../../shared/account-devices-api.ts";
import { isJsonObject } from "../http.ts";

/** Old apps stop sending a block only on a receipt naming that block. */
export function refuseBlock(record: unknown): BlockReceipt {
  return { outcome: "refused", reason: "record_invalid", id: isJsonObject(record) && typeof record.id === "string" ? record.id : "" };
}

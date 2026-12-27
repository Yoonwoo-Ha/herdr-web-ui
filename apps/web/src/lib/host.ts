import { createHostClient, type ApiError } from "@ovis/sdk/host";
import { createWebOvisTransport } from "./api-request-id.ts";
import { t } from "../../../../next/bridge/lib/i18n/translate.ts";

const LOCALIZED_ERRORS: Readonly<Record<string, () => string>> = {
  pc_add_source_bound: () => t("This PC is in an account. Add PCs from your account."),
  pc_add_target_bound: () => t("That PC is in an account. Add it from that account."),
  pc_add_account_unavailable: () => t("Can't add a PC right now. Try again in a moment."),
  remote_response_too_large: () => t("The other PC's answer was larger than this app accepts"),
  remote_response_invalid: () => t("The other PC's answer could not be read"),
  // what a PC answers a device it refuses: where the act can be done instead (apps/host/services/access/devices.ts, apps/host/services/access/auth.ts; local_only
  // from a PC from before account devices had a paired device's rights), so a dialog never shows the PC's own English
  older_device: () => t("Remove it on that PC, or from a device that was added to that PC before it."),
  local_required: () => t("Do this on that PC itself."),
  local_only: () => t("This can only be done on that PC itself."),
  read_only: () => t("This device can only watch."),
  locked: () => t("This PC is locked: only devices approved on its own screen can open it."),
};

/** Whether an answer's detail is this app's own words for its code, not the server's message. */
export const localizedError = (error: ApiError): boolean => error.code !== null && Object.hasOwn(LOCALIZED_ERRORS, error.code);

export const host = createHostClient({
  ...createWebOvisTransport(),
  describeError: code => Object.hasOwn(LOCALIZED_ERRORS, code) ? LOCALIZED_ERRORS[code]!() : undefined,
});

export const { apiFetch } = host.http;

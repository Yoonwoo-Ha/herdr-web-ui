import type { AccountProvider } from "../../../../packages/account/store.ts";
import { useT } from "../lib/i18n.ts";
import { PROVIDER_NAMES } from "../lib/account/providerNames.ts";

/**
 * What a window signed in to another account than this PC's is told, in one place:
 * - `moving`: that account no longer exists, so this PC moves into the window's own by itself (movePc.ts,
 *   moveFromGoneAccount): one line, and nothing to press;
 * - `choose`: it still exists, or that move could not be made: Move this PC to this account, or the PC's own sign-in.
 *   Nothing moves unasked;
 * - `sign-in`: no move from here (Step 2 off, or not this PC's own window), or the PC's account was chosen: which
 *   sign-in leads to it, above the sign-in buttons.
 */
export type OtherAccount =
  | { readonly kind: "moving" }
  /** `busy`: a move is asked for; `cancellable`: one is under way, so Cancel stands where the sign-in was; `failed`: the last one moved nothing */
  | { readonly kind: "choose"; readonly busy: boolean; readonly cancellable: boolean; readonly failed: boolean }
  /** how the PC's owner signed in to its account, when the PC says it */
  | { readonly kind: "sign-in"; readonly provider: AccountProvider | null };

export function OtherAccountNotice({ state, onMove, onCancel, onSignIn }: { readonly state: OtherAccount; readonly onMove: () => void; readonly onCancel: () => void; readonly onSignIn: () => void }) {
  const t = useT();
  const line = (): string => {
    switch (state.kind) {
      case "moving": return t("Moving this PC to this account…");
      case "choose": return t("This PC is in another account.");
      case "sign-in": return state.provider === null
        ? t("This PC is in another account. Sign in the way you used when you first added this PC.")
        : t("This PC is in another account. Sign in with {provider}.", { provider: PROVIDER_NAMES[state.provider] });
      default: return state satisfies never;
    }
  };
  return (
    <>
      <p className="settings-hint" role={state.kind === "moving" ? "status" : "note"} data-testid="connect-other-account">{line()}</p>
      {state.kind === "choose" && (
        <>
          <div className="account-device-actions flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary" disabled={state.busy} aria-busy={state.busy} onClick={onMove}>{t("Move this PC to this account")}</button>
            {state.cancellable
              ? <button type="button" className="btn btn-ghost" onClick={onCancel}>{t("Cancel")}</button>
              : <button type="button" className="btn btn-ghost" onClick={onSignIn}>{t("Sign in with the PC's account")}</button>}
          </div>
          {state.failed && <p className="settings-hint" role="alert">{t("Couldn't move this PC. Try again.")}</p>}
        </>
      )}
    </>
  );
}

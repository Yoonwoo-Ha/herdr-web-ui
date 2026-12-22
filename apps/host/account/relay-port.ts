import type { SignInMethod } from "../../../packages/protocol/account-devices-api.ts";
import type { RelayStatus } from "../../../packages/protocol/protocol.ts";
import type { RelayIdentity } from "../relay/identity.ts";

// Account code depends only on these ports. The pairing fixture checks their signatures against RelayService.

/** What a PC move between accounts (account-move.ts) asks of the relay. */
export interface MoveRelay {
  publicFields(): { server_id: string; public_key: string; relay: string; name?: string } | null;
  currentIdentity(): RelayIdentity | undefined;
  switchWithPass(answer: unknown, account: string, change: () => void): void;
  savedRelayAccount(): string | null;
  setRelayAccount(account: string, provider?: SignInMethod | null): boolean;
}

/** What adding this PC to an account in one press (one-press.ts) asks of the relay. */
export interface OnePressRelay {
  savedRelayAccount(): string | null;
  currentIdentity(): RelayIdentity | undefined;
  setRelayAccount(account: string, provider?: SignInMethod | null): boolean;
  status(): RelayStatus;
  switchSet(): boolean;
  start(): RelayStatus;
}

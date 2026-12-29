import { type DONE, PRESSED } from "../wire/counted.ts";
import type { Change, Counting } from "../wire/v1.ts";
import type { Result } from "./receipts.ts";

/** Who counts how Ovis is used, as far as the person at this PC was told of it and lets it. It never fails, and holds nothing up. */
export interface Counts {
  /** Somebody has Ovis open on such a screen. */
  opened(request: Request, screen: string): void;
  /** What was done or shown on the screen that `request` comes from. Names nobody counts are passed over. */
  used(request: Request, names: readonly string[], shown?: readonly string[]): void;
  /** An answer from Ovis begins in a pane; what it gives back is told whether it arrived. */
  answering(pane: string): (arrived: boolean) => void;
  /** `since` is what `now` said as the alert was sent. */
  alert(what: "delivered" | "opened", since: number): void;
  now(): Counting;
  /** They were now, by the notice of this number, or they want none of it. */
  told(notice: number): void;
  off(): void;
}

/** Called as something begins that is done only once, however often it is asked for; what it gives back, as it ends. */
export type Begins = () => (result: Result) => void;

type Done = typeof DONE[number];

/** Counts `names` once something was delivered. */
export const delivered = (counts: Counts | undefined, request: Request, names: readonly Done[]): Begins => () => ({ result }) => { if (result === "delivered") counts?.used(request, names); };
/** A change of the tabs. Which button, menu or key asked for it nobody tells. */
export const BY_CHANGE: Partial<Record<Change["do"], Done>> = { split: "split_by_button", new_tab: "new_tab_by_button", new_workspace: "new_workspace_by_button", close: "close_pane_by_button" };
/** What a page may say was used there: what the server does it counts itself. */
export const isPressed = (name: string): boolean => name.startsWith("view_") || PRESSED.some((other) => other === name);

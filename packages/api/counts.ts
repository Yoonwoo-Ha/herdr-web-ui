import { CONTROL_NAMES, type DONE, PRESSED, VIEWS } from "../wire/counted.ts";
import type { Change, Counting, Told } from "../wire/v1.ts";
import type { Result } from "./receipts.ts";

/** Who counts how Ovis is used, as far as the person at this PC was told of it and lets it. It never fails, and holds nothing up. */
export interface Counts {
  /** Somebody has Ovis open on such a screen. */
  opened(request: Request, screen: string): void;
  /** What was done or shown on the screen that `request` comes from. Names nobody counts are passed over. */
  used(request: Request, names: readonly string[], shown?: readonly string[]): void;
  /** Which settings of the device with such a screen are not as they came. */
  settings(screen: string, told: NonNullable<Told["settings"]>): void;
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
/** Each change of the tabs, by the names four of them had before these screens. Which button, menu or key asked for it is not told here. */
export const BY_CHANGE: Readonly<Record<Change["do"], Done>> = {
  split: "split_by_button", new_tab: "new_tab_by_button", new_workspace: "new_workspace_by_button", close: "close_pane_by_button", new_worktree: "worktree_create", open_worktree: "worktree_open", delete_worktree: "worktree_remove",
  alone: "layout_alone", bring: "layout_bring", close_tab: "layout_close_tab", close_workspace: "layout_close_workspace", name: "layout_name", name_tab: "layout_name_tab", name_workspace: "layout_name_workspace", order_workspaces: "layout_order_workspaces",
  own_tab: "layout_own_tab", place_tab: "layout_place_tab", put: "layout_put", share: "layout_share", swap: "layout_swap", to_workspace: "layout_to_workspace",
};
/** What a page may say was used there: what the server does it counts itself. */
export const isPressed = (name: string): boolean => HERE.has(name);
const HERE: ReadonlySet<string> = new Set([...PRESSED, ...CONTROL_NAMES, ...VIEWS]);

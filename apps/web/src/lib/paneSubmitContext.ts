import { createContext } from "react";
import type { PaneSubmitRetention } from "./paneSubmitRetention.ts";

export const PaneSubmitContext = createContext<PaneSubmitRetention | null>(null);
export const PanePresentedContext = createContext(true);
export const PaneCachedContext = createContext(false);
/** A cached pane among the most recent ones also watches its pane while this window is in use. */
export const PaneWatchedContext = createContext(false);
/** false for a split tab's pane a phone keeps hidden behind the one it shows: it must not size the shared pty */
export const PaneShownContext = createContext(true);
/** Switch this pane to its terminal without submitting a command. */
export const PaneTerminalContext = createContext<(() => void) | undefined>(undefined);
/** true in the split half that is not active while both halves draw one tab: the active half sizes the
 *  pty, and this half draws its screen at that grid instead of taking it (lib/split.ts) */
export const PaneFollowContext = createContext(false);
export const PanePressContext = createContext<((machineId: string, paneId: string) => void) | null>(null);
/** opens a pane as a row of the roster opens it (App.tsx onRosterOpen): Chat's link to the other pane of a delegated task */
export const PaneOpenContext = createContext<((machineId: string, paneId: string) => void) | null>(null);

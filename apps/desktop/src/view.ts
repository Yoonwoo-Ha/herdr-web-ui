import type { Has } from "../../cli/setup/former.ts";
import type { Step } from "../../cli/setup/steps.ts";
import type { Language } from "./words.ts";

/** What the app's own page shows (renderer/start.html), while there is no page of Ovis to show yet. */
export type View =
  | { readonly is: "opening" }
  /** `here`: this build has an Ovis to set up. */
  | { readonly is: "where"; readonly here: boolean }
  | { readonly is: "which"; readonly app: Has; readonly installed: Has & { readonly version: string | null } }
  | { readonly is: "works"; readonly at: "setsUp" | "updates" | "moves"; readonly step: Step | null }
  /** `signIn`: why it does not start at the next sign-in. */
  | { readonly is: "ready"; readonly signIn: string | null }
  | { readonly is: "moved"; readonly devices: boolean; readonly account: boolean }
  | { readonly is: "failed"; readonly of: "notSetUp" | "notStarted"; readonly why: string; readonly coreOld?: string };

/** What somebody pressed there. */
export type Press =
  | { readonly press: "here"; readonly counts: boolean }
  | { readonly press: "elsewhere" }
  | { readonly press: "keep"; readonly which: "app" | "installed" }
  | { readonly press: "begin"; readonly phone: boolean }
  | { readonly press: "again" }
  | { readonly press: "log" };

export interface Shown { readonly language: Language; readonly view: View }
/** The page's part of the preload. */
export interface StartBridge { onView(listener: (shown: Shown) => void): void; press(press: Press): void }

/** Whether `value`, which came from the page, is one of those. */
export function isPress(value: unknown): value is Press {
  const said = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  switch (said["press"]) {
    case "here": return typeof said["counts"] === "boolean";
    case "keep": return said["which"] === "app" || said["which"] === "installed";
    case "begin": return typeof said["phone"] === "boolean";
    case "elsewhere": case "again": case "log": return true;
    default: return false;
  }
}

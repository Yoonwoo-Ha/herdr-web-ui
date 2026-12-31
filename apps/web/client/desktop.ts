import type { OvisApp } from "../../../packages/wire/desktop-app.ts";

/** The desktop app around this page (apps/desktop): it shows the alerts of this device, and signs in by the browser of the system. */
export const desktop = (globalThis as { readonly ovisApp?: OvisApp }).ovisApp;
/** This page is its small window under the sign in the tray (tray-window.tsx), and none of the screens. */
export const inTray = desktop?.tray !== undefined;
/** Where a press on an alert leads, as the worker of the page has it for one that a PC sent (sw.js). */
export const leadsTo = ({ pane, pc, page }: { pane?: string; pc?: string; page?: true }): string =>
  `${pc === undefined ? "" : `/pc/${encodeURIComponent(pc)}`}${pane === undefined ? "/" : `/pane/${encodeURIComponent(pane)}${page ? "/web/-" : ""}`}`;

/** The buttons of the settings and of what lies over a screen. */
const PRESS = "inline-flex min-h-8.5 items-center justify-center gap-2 rounded-md border px-3 text-sm font-medium disabled:opacity-50 touch:min-h-11";
export const BTN = `${PRESS} border-line bg-box text-strong shadow-control hover:bg-hover`, BTN_GHOST = `${PRESS} border-transparent text-text hover:bg-hover`, BTN_PRIMARY = `${PRESS} border-primary bg-primary text-on-primary hover:opacity-90`;
/** For what nobody brings back. */
export const BTN_DANGER = `${PRESS} border-blocked bg-blocked-soft text-blocked hover:opacity-90`;

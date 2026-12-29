import { OUT, remember } from "./remember.ts";
import { SERVED, visitAt } from "./way.ts";

/** What let this device in is over, as somebody pressed for: nothing of before is shown, and the door of the PC stands there (main.tsx). */
export function letOut(): void {
  if (!SERVED) return location.replace(visitAt());
  remember(OUT, "1");
  // other windows hear it from the store, and this one does not
  dispatchEvent(new Event(OUT));
}

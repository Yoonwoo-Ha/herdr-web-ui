import { useEffect } from "react";

import { tellAppWhichPc } from "../../../../next/bridge/lib/nativeApp.ts";
import { shellMode } from "../../../../next/bridge/lib/shellMode.ts";
import { setUsagePc } from "./usage.ts";

/**
 * The phone app learns which PC this page is (tellAppWhichPc), for the saved PC it opened it as, as the PC's relay ID
 * (its own health's `web_ui.server_id`, "" once a health read names none) and name come in. A relay PC's page on the
 * hosted app is named by its scope. The usage meters learn it too, so an account signed in on several PCs shows its
 * latest numbers on each (lib/usage.ts).
 */
export function useTellAppWhichPc(serverId: string | undefined, name: string | undefined): void {
  useEffect(() => {
    setUsagePc(serverId && name ? { id: serverId, name } : null);
    if (shellMode() !== "relay") tellAppWhichPc({ serverId, name });
  }, [serverId, name]);
}

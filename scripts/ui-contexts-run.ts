import { ensureBuiltClient } from "./built-client.ts";
import { refuseOwnHerdr, runOnOwnHerdr } from "./own-herdr.ts";

/**
 * Each script runs one group (scripts/ui-contexts-<group>-regression.ts), from a fixture of its own, so no script waits on
 * all of them. A group holds what one lane entry has time for: about 45 s of checks.
 */
export const UI_CONTEXT_GROUPS = ["settings", "usage", "alerts", "updates", "terminal", "mobile", "typing", "tabs", "layout", "sizes", "split"] as const;
export type UiContextGroup = typeof UI_CONTEXT_GROUPS[number];

export async function runIsolatedUiContextChecks(group: UiContextGroup, ensureClient = () => ensureBuiltClient("UI context checks"), onOwnHerdr = runOnOwnHerdr): Promise<void> {
  refuseOwnHerdr("UI context checks");
  await ensureClient();
  await onOwnHerdr("UI context checks", async () => {
    const { runUiContextChecks } = await import("./ui-contexts-checks.ts");
    await runUiContextChecks(group);
  });
}

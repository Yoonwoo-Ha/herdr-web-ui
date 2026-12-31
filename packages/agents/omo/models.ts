import type { Runs } from "../../wire/v1.ts";
import type { Screen } from "../agent.ts";
import { fullOf, modelsOf, withFooter } from "../pi/models.ts";
import { linesOf } from "../screen.ts";

/**
 * OmO drops the provider and then the counts on the left as its pane narrows. Only the last footer counts. `1.5K/128K (1.2%)` at
 * the end of its left side says how full the conversation is, with `?` for what it does not know yet and `~` before a window that it only supposes.
 */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  const lines = linesOf(screen.trimEnd()).slice(-6), rule = lines.findLastIndex((line) => /^─{8,}$/.test(line));
  const foot = (rule < 0 ? lines.findLast((line) => line.includes(" • ") && line.includes("%)")) : lines[rule + 1]) ?? "";
  // The last gap separates that from "(provider) name • effort high (shift+tab)" or "name:high".
  const sides = foot.split(/ {2,}/), label = sides.pop()!;
  const [, window, used] = /\/~?([\d.]+[KMB]?) \(([\d.]+)%\)(?: \(\w+\))*$/.exec(sides.at(-1) ?? "") ?? [], now = { ...recorded, context: fullOf(used, window) };
  if (!recorded || (recorded.model && recorded.effort != null) || !(foot.includes("%)") || foot.startsWith("…"))) return now;
  const [, provider, id, level] = /^(?:\(([^()\s]+)\) )?([^()\s…]+?)(?:(?::| • effort )(off|minimal|low|medium|high|xhigh|max)(?: \(\S+\))?)?$/.exec(label) ?? [];
  return !id || id.endsWith("...") ? now : withFooter(now, provider, id, level);
}

export const models = modelsOf("omo");

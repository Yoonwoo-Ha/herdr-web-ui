import type { Runs } from "../../protocol/v1.ts";
import type { Screen } from "../agent.ts";
import { modelsOf, withFooter } from "../pi/models.ts";
import { linesOf } from "../screen.ts";

/** OmO drops the provider and then the counts on the left as its pane narrows. Only the last footer counts. */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  if (!recorded || (recorded.model && recorded.effort != null)) return recorded ?? {};
  const lines = linesOf(screen.trimEnd()).slice(-6), rule = lines.findLastIndex((line) => /^─{8,}$/.test(line));
  const foot = rule < 0 ? lines.findLast((line) => line.includes(" • ") && line.includes("%)")) : lines[rule + 1];
  if (!foot || !(foot.includes("%)") || foot.startsWith("…"))) return recorded;
  // The last gap separates the counts from "(provider) name • effort high (shift+tab)" or "name:high".
  const label = foot.split(/ {2,}/).at(-1)!;
  const [, provider, id, level] = /^(?:\(([^()\s]+)\) )?([^()\s…]+?)(?:(?::| • effort )(off|minimal|low|medium|high|xhigh|max)(?: \(\S+\))?)?$/.exec(label) ?? [];
  if (!id || id.endsWith("...")) return recorded;
  return withFooter(recorded, provider, id, level);
}

export const models = modelsOf("omo");

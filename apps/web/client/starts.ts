import { type Agents, LaunchModel, type Models, type Pc, type Start } from "../../../packages/wire/v1.ts";
import { fields, saved } from "./settings.ts";

/** What `all` says of how an agent is started; nothing of what stands nowhere in it. */
function startIn(all: Record<string, unknown>, agent: string): Partial<Record<"permission" | "model" | "effort", string>> {
  // the choices of all others stand in one map: whoever is not in it was left at, or put back to, what the agent does by itself
  const of = (key: string): unknown => all[key] === undefined ? undefined : fields(all[key])[agent] ?? "";
  // the two that today's client knew first have keys of their own, and a word for no choice
  const first = agent === "claude" || agent === "codex", { model, effort } = first ? { model: all[`${agent}LaunchModel`], effort: all[`${agent}LaunchEffort`] } : all["agentModels"] === undefined ? {} : { model: "", effort: "", ...fields(of("agentModels")) };
  const mode = all[`${agent}LaunchMode`], permission = !first ? of("agentPermissions") : mode === "default" ? "" : mode;
  return Object.fromEntries(Object.entries({ permission, model, effort }).filter(([, word]) => typeof word === "string"));
}
/** Those that let an agent do less by itself than it does where nobody chose anything. */
const CAREFUL = new Set(["plan", "readOnly", "read-only", "ask", "always-ask", "always-ask-cached", "untrusted"]);
/** Those that let one do all of it: beside such a choice of a PC any other of this device lets it do less. */
const FREE = new Set(["on", "bypassPermissions", "fullAccess", "full-access", "yolo", "dangerous", "never", "high"]);
/**
 * How somebody has an agent started: what it may do without asking, its model, and how hard it thinks; "" where they chose
 * nothing. The settings of the page's `own` PC are the ones that open here, and lie over what this device kept of them, as in
 * today's client. What nobody chose in either is as the PC `there` was told, on which the agent runs. What an agent may do
 * without asking has to stand at a PC: what this device alone has of it may be another PC's, or from long ago, and counts
 * only where it lets the agent do less.
 */
export function startsWith(agent: string, own: Pc["settings"], there: Pc["settings"]): Record<"permission" | "model" | "effort", string> {
  const said = startIn(own ?? {}, agent), kept = startIn({ ...fields(saved("ovis:settings")), ...own }, agent), far = startIn(there ?? {}, agent);
  // an effort is one of its model, and not mixed with another one
  const { model = "", effort = "" } = said.model !== undefined || said.effort !== undefined ? said : kept.model || kept.effort ? kept : far;
  return { permission: said.permission ?? (kept.permission && (CAREFUL.has(kept.permission) || (FREE.has(far.permission ?? "") && !FREE.has(kept.permission))) ? kept.permission : far.permission || ""), model, effort };
}
/** What of a wish an agent is started with: only what its PC says that it takes. `models`: those it has, where they are known. */
export function launchOf(one: Agents["agents"][number] | undefined, wish: Record<"permission" | "model" | "effort", string>, models?: Models["models"]): Pick<Start, "permission" | "model" | "effort"> {
  const named = LaunchModel.safeParse(wish.model).success ? wish.model : undefined, model = models?.find(({ id }) => id === named);
  // of a model that nobody lists, as an alias, it is not known which it has
  const effort = one?.efforts?.includes(wish.effort) === true && (!model || model.efforts.includes(wish.effort));
  return { ...one?.permissions?.includes(wish.permission) && { permission: wish.permission }, ...named !== undefined && { model: named }, ...effort && { effort: wish.effort } };
}

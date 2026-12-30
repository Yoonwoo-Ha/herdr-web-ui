import { askProgram, jsonOf, keptList, literal, type ModelChoice } from "../models.ts";

export const models: ModelChoice = {
  keeps: true,
  // a host for clients of its own, which has no conversation until one begins there
  list: keptList(() => askProgram(["muse", "serve", "--no-session-log"], [
    { id: 1, method: "initialize", params: { clientInfo: { name: "ovis", title: "Ovis", version: "0" } } }, { method: "initialized" }, { id: 2, method: "model/list", params: {} },
  ].map((message) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`).join(""), jsonOf((said) => said.id !== 2 ? undefined : (said.result.models as any[]).map(({ modelId: id, displayLabel: name, variants, defaultReasoningEffort: usual }) =>
    ({ id: id as string, name: (name || id) as string, usual: (usual ?? null) as string | null, efforts: (Array.isArray(variants) ? variants : []) as string[] }))))),
  // of an effort only its last line tells
  change: (to) => "effort" in to ? { words: `/effort ${to.effort}`, done: new RegExp(` · ${to.effort}(?= ·| |$)`) } : { words: `/model ${to.model}`, done: new RegExp(` Model set to ${literal(to.model)}(?!\\S)`) },
};

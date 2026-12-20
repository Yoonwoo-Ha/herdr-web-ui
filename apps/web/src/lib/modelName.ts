import type { PaneModelChoice, PaneModelState } from "../../../../packages/protocol/pane-model.ts";

/**
 * Format only complete canonical vendor IDs. An unrecognized suffix, provider, leading zero
 * or noncanonical version stays visible as received. Claude uses 4-0, GPT and GLM omit .0.
 * Version syntax keeps the display independent of a particular release list.
 */
export interface ModelLabel {
  text: string;
  named: boolean;
}

const NUMBER = "[1-9]\\d?";
const CLAUDE = new RegExp(`^(?:anthropic/)?claude-(opus|sonnet|haiku|fable|mythos)-(${NUMBER})(?:-(0|${NUMBER}))?$`, "u");
const GPT = new RegExp(`^gpt-(${NUMBER}(?:\\.${NUMBER})?)(-sol)?$`, "u");
const GLM = new RegExp(`^glm-(${NUMBER}(?:\\.${NUMBER})?)$`, "u");

/** The last path component identifies a model even behind a router. Gemini uses the Antigravity mark. */
export function modelMakerMark(id: string): "claude" | "codex" | "agy" | null {
  const model = id.slice(id.lastIndexOf("/") + 1);
  return model.startsWith("claude-") ? "claude"
    : /^(?:gpt-|codex-|o\d+(?:-|$))/u.test(model) ? "codex"
    : /^gemini(?:-|\s|$)/iu.test(model) ? "agy" : null;
}

export function modelLabel(id: string): ModelLabel {
  const claude = CLAUDE.exec(id);
  if (claude) {
    const family = claude[1]!;
    return { text: `${family.charAt(0).toUpperCase()}${family.slice(1)} ${claude[2]}${claude[3] === undefined ? "" : `.${claude[3]}`}`, named: true };
  }
  const gpt = GPT.exec(id);
  if (gpt) return { text: `GPT-${gpt[1]}${gpt[2] === undefined ? "" : "-Sol"}`, named: true };
  const glm = GLM.exec(id);
  if (glm) return { text: `GLM-${glm[1]}`, named: true };
  return { text: id, named: false };
}

/** A task or thread summary has an ID but no live list to consult. */
export function modelText(id: string | null): string | null {
  return id ? modelLabel(id).text : null;
}

/** A name is for display only. Keep the complete ID for searching, identifying lookalikes and submitting. */
export interface ModelOption extends PaneModelChoice {
  name: string;
  detail: string | null;
}

function counts(names: readonly string[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const name of names) result.set(name, (result.get(name) ?? 0) + 1);
  return result;
}

function displayName({ id, label }: PaneModelChoice): string {
  return !label || label === id ? modelLabel(id).text : label;
}

/** Resolve collisions before filtering so that rows never change names as the user types. */
export function modelOptions(choices: readonly PaneModelChoice[], layout: "compact" | "menu" = "compact"): ModelOption[] {
  const unique = new Map<string, ModelOption>();
  for (const choice of choices) {
    if (!choice.id || unique.has(choice.id)) continue;
    unique.set(choice.id, { ...choice, name: displayName(choice), detail: null });
  }
  const rows = [...unique.values()];

  // The menu has a maker mark. Omit a repeated brand only if the short name is unambiguous.
  if (layout === "menu") {
    const short = rows.map(({ id, name }) => modelMakerMark(id) === "claude" && /^Claude \S/u.test(name) ? name.slice("Claude ".length) : name);
    const occurrences = counts(short);
    short.forEach((name, index) => { if (occurrences.get(name) === 1) rows[index]!.name = name; });
  }

  const groups = new Map<string, ModelOption[]>();
  for (const row of rows) {
    const group = groups.get(row.name);
    if (group) group.push(row);
    else groups.set(row.name, [row]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // A compact label has one line. Use a prefix when it distinguishes the row by itself.
    const prefixes = group.map(({ id }) => id.includes("/") ? id.slice(0, id.indexOf("/")) : "");
    const occurrences = counts(prefixes);
    group.forEach((row, index) => {
      if (row.name === row.id) return;
      const prefix = prefixes[index]!;
      row.detail = layout === "compact" && prefix && occurrences.get(prefix) === 1 ? prefix : row.id;
    });
  }
  return rows;
}

export function modelOptionText({ name, detail }: ModelOption): string {
  return detail === null ? name : `${name} · ${detail}`;
}

/** A transcript may omit the provider. An ambiguous suffix is never a reason to pick a provider. */
export function reportedModelName(id: string, offered: readonly PaneModelChoice[]): ModelLabel {
  const exact = offered.find((choice) => choice.id === id);
  if (exact) {
    const text = displayName(exact);
    return { text, named: text !== id };
  }
  const known = modelLabel(id);
  if (known.named) return known;
  const matches = offered.filter((choice) => choice.id.endsWith(`/${id}`));
  const label = matches.length === 1 ? matches[0]!.label : null;
  return label ? { text: label, named: label !== id } : known;
}

/** Use a provider only when the live control identifies it and the transcript agrees on the model. */
export function pillModel(id: string, state: PaneModelState | null): ModelLabel & { id: string } {
  const current = state?.current.model;
  const offered = state?.models ?? [];
  const providerId = (state?.via === "pi" || state?.via === "omo") && current?.includes("/")
    && (current === id || current.slice(current.indexOf("/") + 1) === id) ? current : null;
  const actual = providerId ?? id;
  const row = modelOptions(offered).find((choice) => choice.id === actual);
  if (!row) return { id: actual, ...reportedModelName(actual, offered) };
  const text = modelOptionText(row);
  return { id: actual, text, named: text !== actual };
}

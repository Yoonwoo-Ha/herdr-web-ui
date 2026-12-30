import { join } from "node:path";
import type { Models, Runs } from "../../wire/v1.ts";
import type { Press, Screen } from "../agent.ts";
import { toml } from "../commands.ts";
import { literal, type ModelChoice } from "../models.ts";
import { linesOf } from "../screen.ts";
import { homesOf } from "./records.ts";

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];

/** Its settings have all models that it offers, also those of the account, by the names its command takes. Of all else in them nothing is told. */
export function modelsIn(config: Record<string, unknown>): Models["models"] {
  return Object.entries(Object(config["models"]) as Record<string, unknown>).flatMap(([id, model]) => {
    if (typeof model !== "object" || model === null || /\s/.test(id)) return [];
    const of = { ...model, ...Object((model as Record<string, unknown>)["overrides"]) } as Record<string, unknown>, can = strings(of["capabilities"]), levels = strings(of["support_efforts"]), always = can.includes("always_thinking");
    const efforts = levels.length > 0 ? [...always ? [] : ["off"], ...levels] : can.includes("thinking") && !always ? ["on", "off"] : [], usual = of["default_effort"];
    return [{ id, name: [of["display_name"], of["model"]].find((name): name is string => typeof name === "string" && name !== "") ?? id, usual: typeof usual === "string" && efforts.includes(usual) ? usual : null, efforts }];
  });
}

/** Its list with the pointer at that one takes Enter. Any other that opened, as the one that asks whether to go on for the price of it, is closed. */
const press = (name: string) => (screen: Screen): Press | null => {
  const lines = linesOf(screen);
  if (lines.some((line) => /^ {1,2}Switch (?:model\?|effort from .*\?)(?: {2}|$)/.test(line))) return { at: "none", key: "esc" };
  if (!lines.some((line) => /^ {1,2}Select a model {2}/.test(line))) return null;
  const row = lines.find((line) => /^ {2,3}❯ /.test(line))?.replace(/^ *❯ /, "");
  return row !== undefined && (row === name || row.startsWith(`${name}  `)) ? { at: row, key: "enter" } : { at: "none", key: "esc" };
};

export const models: ModelChoice = {
  async list() {
    const all = modelsIn(await toml(join((await homesOf({ processes: [], past: true }))[0]!, "config.toml")));
    return all.length > 0 ? all : null;
  },
  keeps: true,
  change(to, _, all) {
    if ("effort" in to) return { words: `/effort ${to.effort}`, press: press(""), done: new RegExp(`(?:Thinking set to|with thinking) ${literal(to.effort)}(?![\\w-])`) };
    const { name } = all.find(({ id }) => id === to.model)!;
    return { words: `/model ${to.model}`, press: press(name), done: new RegExp(`(?:Switched to|Already using) ${literal(name)} with thinking `) };
  },
};

const SIZES: Readonly<Record<string, number>> = { "": 1, k: 1024, M: 1_048_576 };
const sizeOf = (number: string, unit: string): number => Math.round(Number(number) * SIZES[unit]!);
/** Under its box stands `Deep Sea thinking: medium  ~/shop  main`, or what somebody has set in the place of that, and under it always `context: 12% (22.4k/195k)`. */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  const [foot = "", last = ""] = linesOf(screen).filter(Boolean).slice(-2), [, used, unit, window, its] = /(?:^|\s)context: \d+% \(([\d.]+)([kM]?)\/([\d.]+)([kM]?)\)$/.exec(last) ?? [];
  if (window === undefined) return recorded ?? {};
  const effort = / thinking: ([a-z]+)(?: {2}|$)/.exec(foot)?.[1];
  return { ...recorded, ...recorded?.model && recorded.effort === undefined && effort !== undefined && { effort }, context: { used: sizeOf(used!, unit!), window: sizeOf(window, its!) } };
}

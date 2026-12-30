import type { Models } from "../../wire/v1.ts";
import { keptList, literal, type ModelChoice, runProgram } from "../models.ts";

/** Under "Provider models" it tells a line for each: whose it is, its name, how much it holds and says, its levels or `-`, and whether it sees pictures. */
export function modelsIn(lines: readonly string[]): Models["models"] {
  const from = lines.findIndex((line) => line.trim() === "Provider models");
  return from < 0 ? [] : lines.slice(from + 2).flatMap((line) => {
    const [provider, name, , , levels, sees, ...more] = line.trim().split(/ {2,}/);
    return !name || !levels || !/^(?:yes|no)$/.test(sees ?? "") || more.length > 0 ? [] : [{ id: `${provider}/${name}`, name, usual: null, efforts: levels === "-" ? [] : ["off", ...levels.split(",").filter((level) => level !== "off")] }];
  });
}

export const models: ModelChoice = {
  list: keptList(async () => {
    const lines: string[] = [];
    return await runProgram(["gjc", "--list-models"], "", (line) => void lines.push(line)) === "done" ? modelsIn(lines) : null;
  }),
  // it writes what is picked into its settings
  keeps: true,
  change(to, runs, all) {
    if ("effort" in to) return { words: `/effort ${to.effort}`, done: new RegExp(` Reasoning effort set to ${to.effort}\\.`) };
    // one that thinks is not taken without how hard: as it did until now, or as gjc has it by itself
    const efforts = all.find(({ id }) => id === to.model)?.efforts ?? [], level = [runs.effort, "high", efforts.at(-1)].find((one) => one && efforts.includes(one));
    return { words: `/model ${to.model}${level ? `:${level}` : ""}`, done: new RegExp(` Default model set to ${literal(to.model)}[:.]`) };
  },
};

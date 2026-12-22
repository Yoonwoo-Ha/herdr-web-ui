/**
 * The TypeScript models of `formal/`. A model is two files: `<name>.tla.ts`, and `<name>.model.json` with the file it
 * drives, the breaks of that file it must catch, and `slow` where it needs it. No list names the models: a new one is
 * there with its two files, and two branches that each add one touch nothing in common.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./source-scan.ts";

/** One break of a model's target: `before` occurs once in it and becomes `after`, and the model must violate `breaks`. */
export interface TsMutant {
  readonly name: string;
  readonly before: string;
  readonly after: string;
  readonly breaks: string;
}

export interface TsModel {
  readonly name: string;
  readonly file: string;
  readonly data: string;
  readonly target: string;
  /** Its search takes more than about 15 s: `--fast` leaves it and its mutants out. */
  readonly slow?: true;
  readonly mutants: readonly TsMutant[];
}

/** Every model, a-z. One without its data or without a mutant, which would prove nothing, throws, and so does data without its model. */
export function loadTsModels(root: string = repo): readonly TsModel[] {
  const files = readdirSync(join(root, "formal")).sort();
  const named = (ending: string): string[] => files.filter((file) => file.endsWith(ending)).map((file) => file.slice(0, -ending.length));
  const names = named(".tla.ts");
  if (names.length === 0) throw new Error("formal/ has no model: a run would pass without checking anything.");
  const alone = named(".model.json").find((name) => !names.includes(name));
  if (alone !== undefined) throw new Error(`formal/${alone}.model.json has no model: formal/${alone}.tla.ts is not there.`);
  return names.map((name) => {
    const [file, data] = [`formal/${name}.tla.ts`, `formal/${name}.model.json`];
    let read: Pick<TsModel, "target" | "slow" | "mutants">;
    try {
      read = JSON.parse(readFileSync(join(root, data), "utf8")) as typeof read;
    } catch (error) {
      throw new Error(`${file} needs ${data} with its "target" and "mutants": ${(error as Error).message}`, { cause: error });
    }
    if (!read.mutants?.length) throw new Error(`${data} lists no mutant: add a break of ${read.target} that the model must catch.`);
    return { name, file, data, ...read };
  });
}

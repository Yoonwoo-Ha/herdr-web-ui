import { Failure } from "../../../packages/wire/v1-first.ts";
import { language } from "./words.ts";

/** A PC says in English why it did not do something: the same in the words of who reads. */
export const inWords = async (why: string): Promise<string> => language === "en" ? why : (await import("./reasons.ts").catch(() => null))?.translated(why, language) ?? why;

/** What a PC answers instead of doing it. */
export async function refused(said: unknown): Promise<Failure["error"]> {
  const { code, message, pane } = Failure.parse(said).error;
  return { code, message: await inWords(message), ...pane !== undefined && { pane } };
}

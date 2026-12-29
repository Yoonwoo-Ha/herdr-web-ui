import lettersAt from "./fonts/sans/font.css?url";
import { addStyle } from "./settings.ts";
import { styleIn } from "./way.ts";

let added: Promise<void> | undefined;
/** The page's own letters: it only says which are in which file, and the browser asks for those it draws. Whoever wants them asks again where they did not come. */
export const letters = (): Promise<void> => added ??= styleIn(lettersAt).then(addStyle).catch((error: unknown) => { added = undefined; throw error; });

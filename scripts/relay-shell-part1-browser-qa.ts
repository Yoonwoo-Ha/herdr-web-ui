import { runOnOwnHerdr } from "./own-herdr.ts";
import { runScriptPart } from "./script-parts.ts";

await runOnOwnHerdr("relay-shell part 1", () => runScriptPart(1, 3, () => import("./relay-shell-browser-qa.ts")));

import { runOnOwnHerdr } from "./own-herdr.ts";
import { runScriptPart } from "./script-parts.ts";

await runOnOwnHerdr("recent-folders part 2", () => runScriptPart(2, 2, () => import("./recent-folders-regression.ts")));

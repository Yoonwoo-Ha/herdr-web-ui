import { runOnOwnHerdr } from "./own-herdr.ts";
import { runScriptPart } from "./script-parts.ts";

await runOnOwnHerdr("file-viewer part 4", () => runScriptPart(4, 5, () => import("./file-viewer-regression.ts")));

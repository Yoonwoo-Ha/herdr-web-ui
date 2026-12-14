import { runOnOwnHerdr } from "./own-herdr.ts";
import { runScriptPart } from "./script-parts.ts";

await runOnOwnHerdr("file-viewer part 2", () => runScriptPart(2, 5, () => import("./file-viewer-regression.ts")));

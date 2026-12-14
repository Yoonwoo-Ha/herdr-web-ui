import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 3, () => import("./ui-contexts-split-regression.ts"));

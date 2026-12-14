import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 3, () => import("./ui-contexts-split-regression.ts"));

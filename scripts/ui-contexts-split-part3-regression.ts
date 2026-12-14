import { runScriptPart } from "./script-parts.ts";

await runScriptPart(3, 3, () => import("./ui-contexts-split-regression.ts"));

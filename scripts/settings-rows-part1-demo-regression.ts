import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 4, () => import("./settings-rows-demo-regression.ts"));

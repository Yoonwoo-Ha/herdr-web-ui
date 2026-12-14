import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 4, () => import("./settings-rows-demo-regression.ts"));

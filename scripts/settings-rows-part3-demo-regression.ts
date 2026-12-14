import { runScriptPart } from "./script-parts.ts";

await runScriptPart(3, 4, () => import("./settings-rows-demo-regression.ts"));

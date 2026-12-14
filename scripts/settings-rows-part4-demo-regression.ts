import { runScriptPart } from "./script-parts.ts";

await runScriptPart(4, 4, () => import("./settings-rows-demo-regression.ts"));

import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 3, () => import("./composer-draft-demo-regression.ts"));

import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 3, () => import("./composer-draft-demo-regression.ts"));

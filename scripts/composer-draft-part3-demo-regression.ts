import { runScriptPart } from "./script-parts.ts";

await runScriptPart(3, 3, () => import("./composer-draft-demo-regression.ts"));

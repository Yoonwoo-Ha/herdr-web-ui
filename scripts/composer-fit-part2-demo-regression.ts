import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 4, () => import("./composer-fit-demo-regression.ts"));

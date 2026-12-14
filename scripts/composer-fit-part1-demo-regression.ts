import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 4, () => import("./composer-fit-demo-regression.ts"));

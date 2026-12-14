import { runScriptPart } from "./script-parts.ts";

await runScriptPart(3, 4, () => import("./composer-fit-demo-regression.ts"));

import { runScriptPart } from "./script-parts.ts";

await runScriptPart(4, 4, () => import("./composer-fit-demo-regression.ts"));

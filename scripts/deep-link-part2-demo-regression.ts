import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 3, () => import("./deep-link-demo-regression.ts"));

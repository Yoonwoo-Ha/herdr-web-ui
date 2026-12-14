import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 3, () => import("./setup-dialog-demo-regression.ts"));

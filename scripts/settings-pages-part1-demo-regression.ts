import { runScriptPart } from "./script-parts.ts";

await runScriptPart(1, 4, () => import("./settings-pages-demo-regression.ts"));

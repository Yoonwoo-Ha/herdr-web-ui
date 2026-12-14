import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 4, () => import("./settings-pages-demo-regression.ts"));

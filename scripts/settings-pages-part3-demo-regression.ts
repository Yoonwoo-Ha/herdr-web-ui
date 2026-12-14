import { runScriptPart } from "./script-parts.ts";

await runScriptPart(3, 4, () => import("./settings-pages-demo-regression.ts"));

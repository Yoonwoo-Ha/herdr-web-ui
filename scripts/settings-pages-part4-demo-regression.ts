import { runScriptPart } from "./script-parts.ts";

await runScriptPart(4, 4, () => import("./settings-pages-demo-regression.ts"));

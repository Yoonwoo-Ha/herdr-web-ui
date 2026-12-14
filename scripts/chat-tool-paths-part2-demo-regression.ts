import { runScriptPart } from "./script-parts.ts";

await runScriptPart(2, 2, () => import("./chat-tool-paths-demo-regression.ts"));

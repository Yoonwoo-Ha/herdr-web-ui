import { runScriptPart } from "./script-parts.ts";

await runScriptPart(4, 5, () => import("./device-security-demo-regression.ts"));

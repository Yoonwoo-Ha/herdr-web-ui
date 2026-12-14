import { runScriptPart } from "./script-parts.ts";

await runScriptPart(3, 5, () => import("./device-security-demo-regression.ts"));

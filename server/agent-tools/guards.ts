import { isRecord } from "../../shared/harness-tool.ts";

/** The subset of JSON Schema the tool schemas use (shared/harness-contract.schema.json, `tools` and `legacy_tools`). */
interface Field {
  readonly type?: string; readonly enum?: readonly unknown[]; readonly pattern?: string; readonly minimum?: number; readonly maximum?: number;
  readonly maxLength?: number; readonly maxItems?: number; readonly items?: Field;
  readonly required?: readonly string[]; readonly properties?: Readonly<Record<string, Field>>; readonly oneOf?: readonly Field[];
}
function valid(field: Field, val: unknown): boolean {
  if (field.oneOf) return field.oneOf.filter(f => valid(f, val)).length === 1;
  if (field.type === "object") {
    const properties = field.properties ?? {};
    return isRecord(val) && !field.required?.some(k => !Object.hasOwn(val, k))
      && Object.entries(val).every(([name, v]) => Object.hasOwn(properties, name) && properties[name] !== undefined && valid(properties[name], v));
  }
  if (field.type === "array") return Array.isArray(val) && val.length > 0 && val.length <= (field.maxItems ?? 0)
    && val.every(i => Number.isSafeInteger(i) && i >= (field.items?.minimum ?? 0) && i <= (field.items?.maximum ?? 0));
  if (field.type === "integer") return typeof val === "number" && Number.isSafeInteger(val) && val >= (field.minimum ?? 1) && val <= (field.maximum ?? 45);
  return typeof val === "string" && val.trim() !== "" && (!field.maxLength || val.length <= field.maxLength) && (!field.enum || field.enum.includes(val)) && (!field.pattern || new RegExp(field.pattern).test(val));
}
export function validArgs(schema: object, args: unknown): args is Record<string, unknown> {
  return valid({ ...schema as Field, type: "object" }, args);
}

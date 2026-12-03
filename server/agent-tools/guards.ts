import { isRecord } from "../../shared/harness-tool.ts";

/** The subset of JSON Schema the tool schemas use (shared/harness-contract.schema.json, `tools` and `legacy_tools`). */
interface Field {
  readonly type?: string; readonly enum?: readonly unknown[]; readonly pattern?: string; readonly minimum?: number; readonly maximum?: number;
  readonly minLength?: number; readonly maxLength?: number; readonly maxItems?: number; readonly items?: Field;
  readonly required?: readonly string[]; readonly properties?: Readonly<Record<string, Field>>; readonly oneOf?: readonly Field[];
  /** a map of free names (`env`): each name matches `propertyNames`, each value `additionalProperties`, at most `maxProperties` */
  readonly additionalProperties?: Field | boolean; readonly propertyNames?: Field; readonly maxProperties?: number;
}
function valid(field: Field, val: unknown): boolean {
  if (field.oneOf) return field.oneOf.filter(f => valid(f, val)).length === 1;
  // a JSON object of the caller's own shape (json_schema): checked whole where it is used
  if (field.type === "object" && field.additionalProperties === true) return isRecord(val);
  if (field.type === "object" && field.additionalProperties) {
    const values = field.additionalProperties as Field, names = field.propertyNames ?? {};
    return isRecord(val) && Object.keys(val).length <= (field.maxProperties ?? 0) && Object.entries(val).every(([name, v]) => valid(names, name) && valid(values, v));
  }
  if (field.type === "object") {
    const properties = field.properties ?? {};
    return isRecord(val) && !field.required?.some(k => !Object.hasOwn(val, k))
      && Object.entries(val).every(([name, v]) => Object.hasOwn(properties, name) && properties[name] !== undefined && valid(properties[name], v));
  }
  if (field.type === "array") return Array.isArray(val) && val.length > 0 && val.length <= (field.maxItems ?? 0) && val.every(i => field.items !== undefined && valid(field.items, i));
  if (field.type === "boolean") return typeof val === "boolean";
  if (field.type === "integer") return typeof val === "number" && Number.isSafeInteger(val) && val >= (field.minimum ?? 1) && val <= (field.maximum ?? 45);
  if (field.type === undefined && field.enum === undefined && field.pattern === undefined) return true;
  // a string field is something more than blanks, but where its schema says `minLength: 0` (text typed as it is)
  return typeof val === "string" && (field.minLength === 0 || val.trim() !== "") && (!field.maxLength || val.length <= field.maxLength) && (!field.enum || field.enum.includes(val)) && (!field.pattern || new RegExp(field.pattern).test(val));
}
export function validArgs(schema: object, args: unknown): args is Record<string, unknown> {
  return valid({ ...schema as Field, type: "object" }, args);
}

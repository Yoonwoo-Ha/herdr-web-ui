import { isRecord } from "../../shared/harness-tool.ts";

/**
 * FAP `json_schema` (structured output): the subset of JSON Schema Ovis checks an answer against, the stricter form an
 * agent that enforces a schema itself needs (Codex's output schema), and the answer's last JSON block.
 */
type Json = Record<string, unknown>;
/** where in the schema a keyword or form is not one Ovis can hold, and what it needs instead */
export interface SchemaProblem { readonly path: string; readonly needs: string }

/** the most bytes a schema may take: it rides on every prompt of its thread */
export const SCHEMA_MAX_BYTES = 8192;
const TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);
/** keywords that only describe */
const NOTES = new Set(["$schema", "$id", "title", "description", "default", "examples", "$comment"]);
/** keywords checked; `pattern` is not: a caller's regex would run on the server with no bound on its time */
const CHECKED = new Set(["type", "properties", "required", "additionalProperties", "items", "enum", "const", "minLength", "maxLength",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minItems", "maxItems", "anyOf", "oneOf", "allOf"]);
const COMPOSED = ["anyOf", "oneOf", "allOf"] as const;
/** the deepest nesting a strict schema may have (OpenAI structured outputs) */
const STRICT_DEPTH = 10;

/** The first part of `schema` Ovis cannot check an answer against, or null. */
export function schemaProblem(schema: unknown, path = "$"): SchemaProblem | null {
  if (path === "$" && Buffer.byteLength(JSON.stringify(schema ?? null)) > SCHEMA_MAX_BYTES) return { path, needs: `a schema of at most ${SCHEMA_MAX_BYTES} bytes` };
  if (!isRecord(schema)) return { path, needs: "an object" };
  for (const [key, value] of Object.entries(schema)) {
    const at = `${path}.${key}`;
    if (NOTES.has(key)) continue;
    if (!CHECKED.has(key)) return { path: at, needs: `one of the keywords ${[...CHECKED].join(", ")}` };
    if (key === "type" && !(typeof value === "string" ? TYPES.has(value) : Array.isArray(value) && value.length > 0 && value.every(t => typeof t === "string" && TYPES.has(t)))) return { path: at, needs: "a JSON type or a list of them" };
    if (key === "required" && !(Array.isArray(value) && value.every(name => typeof name === "string"))) return { path: at, needs: "a list of property names" };
    if (key === "enum" && !Array.isArray(value)) return { path: at, needs: "a list of values" };
    if (["minLength", "maxLength", "minItems", "maxItems"].includes(key) && !(Number.isInteger(value) && (value as number) >= 0)) return { path: at, needs: "a whole number of at least 0" };
    if (["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"].includes(key) && typeof value !== "number") return { path: at, needs: "a number" };
    if (key === "properties") {
      if (!isRecord(value)) return { path: at, needs: "an object of schemas" };
      for (const [name, sub] of Object.entries(value)) { const inner = schemaProblem(sub, `${at}.${name}`); if (inner) return inner; }
    }
    if ((key === "items" || key === "additionalProperties") && typeof value !== "boolean") { const inner = schemaProblem(value, at); if (inner) return inner; }
    if ((COMPOSED as readonly string[]).includes(key)) {
      if (!Array.isArray(value) || value.length === 0) return { path: at, needs: "a non-empty list of schemas" };
      for (const [index, sub] of value.entries()) { const inner = schemaProblem(sub, `${at}[${index}]`); if (inner) return inner; }
    }
  }
  return null;
}

/**
 * The first part of `schema` an agent that enforces it strictly cannot take: the root is an object, no composition
 * keyword appears, and every object closes its properties and requires each of them. Ovis never rewrites a schema to
 * fit: the caller changes it.
 */
export function strictProblem(schema: unknown, path = "$", depth = 0): SchemaProblem | null {
  if (!isRecord(schema)) return { path, needs: "an object" };
  if (path === "$" && schema.type !== "object") return { path: `${path}.type`, needs: "\"object\" at the root" };
  if (depth > STRICT_DEPTH) return { path, needs: `at most ${STRICT_DEPTH} levels of nesting` };
  // anyOf below the root is one of the strict forms; the others, and anyOf at the root, are not
  for (const key of ["oneOf", "allOf", "not", "if", "then", "else", ...(path === "$" ? ["anyOf"] : [])]) if (key in schema) return { path: `${path}.${key}`, needs: "no composition keyword but a nested anyOf in a strict schema" };
  if (Array.isArray(schema.anyOf)) for (const [index, sub] of schema.anyOf.entries()) { const inner = strictProblem(sub, `${path}.anyOf[${index}]`, depth + 1); if (inner) return inner; }
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.includes("object") || isRecord(schema.properties)) {
    if (schema.additionalProperties !== false) return { path: `${path}.additionalProperties`, needs: "false on every object" };
    const names = Object.keys(isRecord(schema.properties) ? schema.properties : {});
    const required = Array.isArray(schema.required) ? schema.required : [];
    const missing = names.find(name => !required.includes(name));
    if (missing !== undefined) return { path: `${path}.required`, needs: `every property listed, "${missing}" too` };
    for (const name of names) { const inner = strictProblem((schema.properties as Json)[name], `${path}.properties.${name}`, depth + 1); if (inner) return inner; }
  }
  if (isRecord(schema.items)) return strictProblem(schema.items, `${path}.items`, depth + 1);
  return null;
}

const typeOf = (value: unknown): string => value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
/** JSON equality: object keys in any order, array items in theirs */
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameJson(item, b[index]));
  if (isRecord(a) || isRecord(b)) {
    if (!isRecord(a) || !isRecord(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
  }
  return a === b;
}

/** Where `value` breaks `schema` (one checked by schemaProblem), or null when it holds. */
export function violation(schema: Json, value: unknown, path = "$"): string | null {
  if (typeof value === "number" && !Number.isFinite(value)) return `${path} is a number JSON cannot hold`;
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = typeOf(value);
    if (!types.some(t => t === actual || t === "number" && actual === "integer")) return `${path} is ${actual}, not ${types.join(" or ")}`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some(option => sameJson(option, value))) return `${path} is none of the allowed values`;
  if ("const" in schema && !sameJson(schema.const, value)) return `${path} is not the required value`;
  if (typeof value === "string") {
    const length = [...value].length;
    if (typeof schema.minLength === "number" && length < schema.minLength) return `${path} is shorter than ${schema.minLength}`;
    if (typeof schema.maxLength === "number" && length > schema.maxLength) return `${path} is longer than ${schema.maxLength}`;
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) return `${path} is below ${schema.minimum}`;
    if (typeof schema.maximum === "number" && value > schema.maximum) return `${path} is above ${schema.maximum}`;
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) return `${path} is not above ${schema.exclusiveMinimum}`;
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) return `${path} is not below ${schema.exclusiveMaximum}`;
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) return `${path} has fewer than ${schema.minItems} items`;
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) return `${path} has more than ${schema.maxItems} items`;
    if (schema.items === false && value.length > 0) return `${path} takes no items`;
    if (isRecord(schema.items)) for (const [index, item] of value.entries()) { const broken = violation(schema.items, item, `${path}[${index}]`); if (broken) return broken; }
  }
  if (isRecord(value)) {
    for (const name of Array.isArray(schema.required) ? schema.required as string[] : []) if (!Object.hasOwn(value, name)) return `${path}.${name} is missing`;
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const [name, item] of Object.entries(value)) {
      const sub = Object.hasOwn(properties, name) ? properties[name] : schema.additionalProperties;
      if (sub === false) return `${path}.${name} is not allowed`;
      if (isRecord(sub)) { const broken = violation(sub, item, `${path}.${name}`); if (broken) return broken; }
    }
  }
  if (Array.isArray(schema.allOf)) for (const sub of schema.allOf as Json[]) { const broken = violation(sub, value, path); if (broken) return broken; }
  if (Array.isArray(schema.anyOf) && !(schema.anyOf as Json[]).some(sub => violation(sub, value, path) === null)) return `${path} matches none of its anyOf schemas`;
  if (Array.isArray(schema.oneOf) && (schema.oneOf as Json[]).filter(sub => violation(sub, value, path) === null).length !== 1) return `${path} does not match exactly one of its oneOf schemas`;
  return null;
}

/** the fenced blocks of an answer, line by line: a fence closes only on a line of its own with at least its opening's backticks */
function fencedBlocks(answer: string): string[] {
  const blocks: string[] = [];
  let open: { ticks: number; lines: string[] } | null = null;
  for (const line of answer.split("\n")) {
    if (open === null) {
      const start = /^\s*(`{3,})[^`]*$/.exec(line);
      if (start) open = { ticks: start[1]!.length, lines: [] };
    } else if (new RegExp(`^\\s*\`{${open.ticks},}\\s*$`).test(line)) { blocks.push(open.lines.join("\n")); open = null; }
    else open.lines.push(line);
  }
  // a block left open at the end is still the answer's last one: checked, never passed over for an earlier one
  if (open !== null) blocks.push(open.lines.join("\n"));
  return blocks;
}
/** the JSON an answer ends with, after any words before it (an agent's commentary ahead of its final JSON), or undefined */
function trailingJson(answer: string): unknown {
  const text = answer.trim();
  try { return JSON.parse(text); } catch { /* words come before it */ }
  // from the earliest candidate start, so the whole value wins over a part of it; the words before a JSON answer are few,
  // so the first 256 starts are tried
  const starts = [...text.matchAll(/[[{]/g)].map(match => match.index!).slice(0, 256);
  for (const start of starts) {
    try { return JSON.parse(text.slice(start)); } catch { /* not a JSON value from here to the end */ }
  }
  return undefined;
}

/**
 * The answer's structured output: its last fenced block (a later block is the agent's final word; a broken last block
 * is an error even when an earlier one was fine), else the JSON the answer ends with (an agent that enforces the schema
 * answers with it, perhaps after a line of its own). `error` says why there is none.
 */
export function structuredAnswer(schema: Json, answer: string | null): { output: unknown } | { error: string } {
  if (answer === null || answer.trim() === "") return { error: "The answer holds no JSON block." };
  const blocks = fencedBlocks(answer);
  let output: unknown;
  if (blocks.length > 0) {
    try { output = JSON.parse(blocks.at(-1)!); } catch { return { error: "The answer's last JSON block is not valid JSON." }; }
  } else {
    output = trailingJson(answer);
    if (output === undefined) return { error: "The answer holds no JSON block." };
  }
  const broken = violation(schema, output);
  return broken ? { error: `The answer's last JSON block does not match the schema: ${broken}.` } : { output };
}

/**
 * A finished turn's structured outcome from its final message, and whether it may be kept with the turn: only an answer
 * that was there is kept. One not read yet (the agent's transcript still being written) is an error for this read alone,
 * so a later read that finds the answer checks it.
 */
export function structuredOutcome(schema: Json, message: { text?: unknown; truncated?: unknown } | null): { outcome: { output: unknown } | { error: string }; keep: boolean } {
  if (message?.truncated === true) return { outcome: { error: "The answer is longer than Ovis keeps, so its JSON block was not checked." }, keep: true };
  const text = typeof message?.text === "string" ? message.text : null;
  return { outcome: structuredAnswer(schema, text), keep: text !== null };
}

/** The one line a prompt carries for an agent that does not enforce the schema itself (FAP `prompted`). */
export const schemaPrompt = (task: string, schema: Json) =>
  `${task} (End your answer with one fenced JSON block that matches this JSON Schema: ${JSON.stringify(schema)})`;

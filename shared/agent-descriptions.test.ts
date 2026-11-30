import { expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_CATALOG } from "./agent-catalog.ts";
import { AGENT_DESCRIPTIONS } from "./agent-descriptions.ts";
import schema from "./harness-contract.schema.json";

type Node = Record<string, any>;
/** The JSON Schema subset `$defs.AgentDescription` uses, strictly: an unknown key or a missing one is an error. */
function errors(node: Node, value: unknown, at = "$"): string[] {
  if (node.$ref) return errors((schema.$defs as Node)[String(node.$ref).split("/").pop()!], value, at);
  if (node.oneOf) return node.oneOf.filter((option: Node) => errors(option, value, at).length === 0).length === 1 ? [] : [`${at}: not exactly one of oneOf`];
  if (node.anyOf) return node.anyOf.some((option: Node) => errors(option, value, at).length === 0) ? [] : [`${at}: none of anyOf`];
  if ("const" in node) return value === node.const ? [] : [`${at}: not ${JSON.stringify(node.const)}`];
  if (node.enum) return node.enum.includes(value) ? [] : [`${at}: not one of ${JSON.stringify(node.enum)}`];
  const kind = value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
  const types: string[] = [node.type ?? []].flat();
  if (types.length && !types.includes(kind)) return [`${at}: a ${kind}, not ${types.join("|")}`];
  if (kind === "array") {
    const list = value as unknown[];
    return [...(list.length < (node.minItems ?? 0) ? [`${at}: too few items`] : []), ...(node.items ? list.flatMap((item, i) => errors(node.items, item, `${at}[${i}]`)) : [])];
  }
  if (kind !== "object") return [];
  const object = value as Node, properties: Node = node.properties ?? {};
  return [
    ...(node.required ?? []).filter((key: string) => !(key in object)).map((key: string) => `${at}: no ${key}`),
    ...Object.entries(object).flatMap(([key, item]) => key in properties ? errors(properties[key], item, `${at}.${key}`)
      : node.additionalProperties === false ? [`${at}: unknown ${key}`] : typeof node.additionalProperties === "object" ? errors(node.additionalProperties, item, `${at}.${key}`) : []),
  ];
}

it("every description file is valid, named by its catalog id, and loaded", () => {
  const dir = join(import.meta.dir, "agents");
  const files = readdirSync(dir).filter(name => name.endsWith(".json")).sort();
  const catalog = new Set(AGENT_CATALOG.map(entry => entry.id));
  for (const name of files) {
    const description = JSON.parse(readFileSync(join(dir, name), "utf8"));
    expect({ name, errors: errors({ $ref: "#/$defs/AgentDescription" }, description) }).toEqual({ name, errors: [] });
    expect(`${description.id}.json`).toBe(name);
    expect(catalog.has(description.id)).toBeTrue();
  }
  expect(AGENT_DESCRIPTIONS.map(description => `${description.id}.json`).sort()).toEqual(files);
});

it("the checker refuses what the schema does not allow", () => {
  const description = { id: "x", wires: [{ wire: "acp", command: { binary: "x", args: [] }, modes: {} }] };
  expect(errors({ $ref: "#/$defs/AgentDescription" }, description)).toEqual([]);
  expect(errors({ $ref: "#/$defs/AgentDescription" }, { ...description, extra: 1 })).toEqual(["$: unknown extra"]);
  expect(errors({ $ref: "#/$defs/AgentDescription" }, { id: "x", wires: [{ wire: "acp", command: { binary: "x", args: [] } }] })).toHaveLength(1);
  expect(errors({ $ref: "#/$defs/AgentDescription" }, { id: "x", wires: [] })).toEqual(["$.wires: too few items"]);
});

it("allows native wire settings alongside an existing agent's other wires", () => {
  const description = { fap: 1, label: "Native test", id: "native-test", wires: [
    { wire: "fap", command: ["test-agent", "--stdio"], steer: true, resume: true, usage: "tokens+cost", env: { REGION: "west" } },
    { wire: "acp", command: { binary: "test-agent", args: [] }, modes: {} },
  ] };
  expect(errors(schema.$defs.AgentDescription, description)).toEqual([]);
  expect(errors(schema.$defs.AgentDescription, { ...description, fap: 2 })).toHaveLength(1);
  expect(errors(schema.$defs.AgentDescription, { ...description, wires: [{ wire: "fap", command: "test-agent" }] })).toHaveLength(1);
});

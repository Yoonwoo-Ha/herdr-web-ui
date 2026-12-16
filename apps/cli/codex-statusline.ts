import { codexStatusMarker } from "../../packages/protocol/codex-statusline.ts";

export const codexStatuslineResource = {
  uri: "ui://ovis/codex-statusline",
  name: "Ovis Chat",
  mimeType: "application/json",
};

export const codexStatuslineTool = {
  name: "ovis_statusline",
  title: codexStatuslineResource.name,
  description: "Display a short-lived conversation marker for Ovis Chat in the Codex footer.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  _meta: { "openai/ui": { entrypoints: [{ type: "statusline", resourceUri: codexStatuslineResource.uri }] } },
} as const;

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object" && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

export function codexStatuslineTree(meta: unknown) {
  const snapshot = field(meta, "com.openai/codex-statusline-state");
  const id = field(field(snapshot, "thread"), "id");
  const marker = typeof id === "string" ? codexStatusMarker(id) : null;
  return marker === null ? null : { type: "text", children: [marker] };
}

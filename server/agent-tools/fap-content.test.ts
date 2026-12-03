import { expect, it } from "bun:test";
import { ContentMessage, MAX_CONTENT_BLOCK_BYTES } from "./fap-content.ts";

it("counts every forwarded string, including media and resource URIs and annotation strings", () => {
  const long = "x".repeat(MAX_CONTENT_BLOCK_BYTES);
  for (const block of [
    { type: "image", data: "YQ==", mime_type: "image/png", uri: long },
    { type: "audio", data: "YQ==", mime_type: long },
    { type: "resource", resource: { uri: long, text: "a" } },
    { type: "resource", resource: { uri: "file:///a", blob: "YQ==", mime_type: long } },
    { type: "text", text: "a", annotations: { last_modified: long } },
    { type: "text", text: "a", extension: { strings: [long] } },
  ]) {
    expect(ContentMessage.parse([block])).toMatchObject({
      error: { code: "message_too_large", details: { index: 0, type: block.type, bytes: expect.any(Number), limit: MAX_CONTENT_BLOCK_BYTES } },
    });
  }
});

it("refuses a picture or a sound with no data", () => {
  for (const type of ["image", "audio"]) {
    expect(ContentMessage.parse([{ type, mime_type: `${type}/x`, data: "" }])).toMatchObject({ kind: "error", error: { code: "invalid_arguments", details: { index: 0 } } });
  }
});

it("counts a block's _meta toward its size limit", () => {
  const block = { type: "image", mime_type: "image/png", data: "eA==", _meta: { note: "x".repeat(MAX_CONTENT_BLOCK_BYTES) } };
  expect(ContentMessage.parse([block])).toMatchObject({ kind: "error", error: { code: "message_too_large", details: { index: 0, type: "image", limit: MAX_CONTENT_BLOCK_BYTES } } });
});

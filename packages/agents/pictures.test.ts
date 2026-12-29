import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "./index.ts";
import type { Json } from "./jsonl.ts";

const folder = mkdtempSync(join(tmpdir(), "pictures-"));
afterAll(() => rmSync(folder, { recursive: true }));
const timestamp = "2026-12-24T03:00:00.000Z", text = (words: string): Json => ({ type: "text", text: words });

/** Two pictures with words, one without, a call that is answered with one, and a drawing, which could hold a script. */
const claude = (type: string, data: string): Json => ({ type: "image", source: { type: "base64", media_type: `image/${type}`, data } });
const codex = (type: string, data: string): Json[] => [{ type: "input_text", text: '<image name=[Image #1] path="/tmp/a.png">' }, { type: "input_image", image_url: `data:image/${type};base64,${data}` }, { type: "input_text", text: "</image>" }];
const pi = (type: string, data: string): Json => ({ type: "image", mimeType: `image/${type}`, data });
const user = (content: Json[]): Json => ({ type: "user", timestamp, permissionMode: "default", message: { role: "user", content } }), item = (payload: Json): Json => ({ type: "response_item", timestamp, payload }), message = (value: Json): Json => ({ type: "message", timestamp, message: value });
const RECORDS: Record<string, Json[]> = {
  claude: [
    user([text("Look"), claude("png", "QQ=="), claude("jpeg", "Qg==")]), user([claude("gif", "Qw==")]),
    { type: "assistant", timestamp, message: { content: [{ type: "tool_use", id: "t", name: "Read", input: { file_path: "a.png" } }] } }, user([{ type: "tool_result", tool_use_id: "t", content: [claude("webp", "RA==")] }]), user([text("And"), claude("svg+xml", "RQ==")]),
  ],
  codex: [
    item({ type: "message", role: "user", content: [...codex("png", "QQ=="), ...codex("jpeg", "Qg=="), { type: "input_text", text: "Look" }] }), item({ type: "message", role: "user", content: codex("gif", "Qw==") }),
    item({ type: "function_call", call_id: "t", name: "view_image", arguments: '{"path":"a.png"}' }), item({ type: "function_call_output", call_id: "t", output: codex("webp", "RA==") }), item({ type: "message", role: "user", content: [...codex("svg+xml", "RQ=="), { type: "input_text", text: "And" }] }),
  ],
  pi: [
    message({ role: "user", content: [text("Look"), pi("png", "QQ=="), pi("jpeg", "Qg==")] }), message({ role: "user", content: [pi("gif", "Qw==")] }),
    message({ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "t", name: "read", arguments: { path: "a.png" } }] }), message({ role: "toolResult", toolCallId: "t", toolName: "read", content: [pi("webp", "RA==")] }), message({ role: "user", content: [text("And"), pi("svg+xml", "RQ==")] }),
  ],
};

it.each(Object.entries(RECORDS))("gives the pictures of %s one by one", async (id, lines) => {
  const file = join(folder, `${id}.jsonl`), { records } = agentOf(id)!;
  writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  const { entries } = (await records!.read(file))!, of = async (at: number, n: number): Promise<unknown> => await records!.picture!(file, entries[at]!.id, n);
  expect(entries.map((entry) => [entry.type, "pictures" in entry ? entry.pictures : 0])).toEqual([["user", 2], ["user", 1], ["tool", 1], ["user", 0]]);
  expect(entries.slice(0, 2)).toMatchObject([{ text: "Look" }, { text: "" }]);
  expect([await of(0, 0), await of(0, 1), await of(1, 0), await of(2, 0)]).toEqual([{ type: "image/png", data: "QQ==" }, { type: "image/jpeg", data: "Qg==" }, { type: "image/gif", data: "Qw==" }, { type: "image/webp", data: "RA==" }]);
  expect([await of(0, 2), await of(3, 0)]).toEqual([null, null]);
});

it("gives a picture that omp keeps beside its sessions, unless it is another one by now", async () => {
  const bytes = Buffer.from("RIFF"), digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex"), { records } = agentOf("omp")!;
  for (const name of ["sessions/shop", "blobs"]) mkdirSync(join(folder, "omp", name), { recursive: true });
  const file = join(folder, "omp/sessions/shop/a.jsonl"), blob = join(folder, "omp/blobs", digest);
  writeFileSync(file, `${JSON.stringify(message({ role: "user", content: [text("Look"), pi("webp", `blob:sha256:${digest}`)] }))}\n`);
  writeFileSync(blob, bytes);
  const { entries } = (await records!.read(file))!, of = async (): Promise<unknown> => await records!.picture!(file, entries[0]!.id, 0);
  expect(await of()).toEqual({ type: "image/webp", data: bytes.toString("base64") });
  writeFileSync(blob, "another");
  expect(await of()).toBeNull();
});

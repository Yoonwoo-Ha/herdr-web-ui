import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { readFilePreviewText } from "./filePreviewText.ts";

test("a chunked UTF-8 file preview returns exactly the whole characters within its byte budget (#785)", async () => {
  const char = fc.constantFrom("a", "é", "한", "🦉");
  await fc.assert(fc.asyncProperty(
    fc.array(char, { minLength: 1, maxLength: 32 }),
    fc.integer({ min: 1, max: 120 }),
    fc.integer({ min: 1, max: 12 }),
    async (chars, limit, chunkSize) => {
      const encoder = new TextEncoder();
      const bytes = encoder.encode(chars.join(""));
      const response = new Response(new ReadableStream({
        start(controller) {
          for (let i = 0; i < bytes.length; i += chunkSize) controller.enqueue(bytes.slice(i, i + chunkSize));
          controller.close();
        },
      }));
      let used = 0;
      const expected = chars.filter((char) => (used += encoder.encode(char).length) <= limit).join("");
      const preview = await readFilePreviewText(response, limit);
      expect(preview.text).toBe(expected);
      expect(preview.truncated).toBe(bytes.length > limit);
    },
  ));
});

import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { parseClip, VoiceService } from "./voice.ts";

test("voice requests fill the provider's field budget with hints only after required fields (#2235)", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-voice-property-"));
  try {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 70 }), fc.constantFrom("en", "vi", "ko"), async (count, language) => {
      const input = new FormData();
      input.set("audio", new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" }), "clip.webm");
      input.set("mode", "chat");
      const hints = Array.from({ length: count }, (_, i) => `/command-${i}`);
      input.set("keywords", JSON.stringify(hints));
      input.set("language", language);
      const seen: FormData[] = [];
      const service = new VoiceService({ stateDir, env: { OVIS_OPENAI_API_KEY: "unit-test-key" }, async fetch(_url, init) {
        if (init.body instanceof FormData) seen.push(init.body);
        return new Response('data: {"type":"transcript.text.done","text":"ok"}\n\n', { headers: { "content-type": "text/event-stream" } });
      } });
      const stream = await service.transcribe(parseClip(input), new AbortController().signal);
      await new Response(stream).text();
      const languages = language === "en" ? ["en"] : [language, "en"];
      const kept = hints.slice(0, 32 - 4 - languages.length);
      expect(seen.map((form) => [...form.keys()].filter((key) => key !== "keywords[]" && key !== "languages[]").sort()))
        .toEqual([["file", "model", "prompt", "stream"]]);
      expect(seen.map((form) => form.getAll("languages[]"))).toEqual([languages]);
      expect(seen.map((form) => form.getAll("keywords[]"))).toEqual([kept]);
    }));
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

import { afterEach, expect, it } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { ja } from "./chat/words-ja.ts";
import { zh } from "./chat/words-zh.ts";
import { Outbox } from "./outbox.ts";

// the words ask for it as they are loaded
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
const { ko, refusedFor, t } = await import("./chat/words.ts");

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { await server?.stop(true); });

const LANGUAGES = { en: t, ko, ja, zh }, CODES = ["no_room", "not_allowed", "failed"];
/** What a PC may answer that does not take a file: with a code that has words here, with one of a later or another kind, or as another program would that stands in between. */
const answers = fc.oneof(
  fc.record({ status: fc.constantFrom(400, 404, 413, 500, 507), code: fc.constantFrom(...CODES, "read_only", "elsewhere", "of_later", "constructor"), message: fc.constantFrom("The disk of the PC is full", "This device may only watch", "The files of that machine are not on this PC") }),
  fc.record({ status: fc.constantFrom(400, 404, 413, 500), code: fc.constant(undefined), message: fc.constantFrom("", "<html>Bad gateway</html>", "[]") }),
);
it("tells whoever sent a file why its PC did not take it, in every language, and by the PC's own words where there are none here (#4612)", async () => {
  await fc.assert(fc.asyncProperty(answers, fc.integer({ min: 1, max: 3 }), fc.nat(2), async ({ status, code, message }, files, fails) => {
    let nth = 0, typed = 0;
    server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname.endsWith("/message")) { typed++; return Response.json({ request: "", result: "delivered" }); }
      if (searchParams.get("of")!.endsWith(`-${fails % files}`)) return code === undefined ? new Response(message, { status }) : Response.json({ error: { code, message } }, { status });
      const there = Number(searchParams.get("at")) + (await request.arrayBuffer()).byteLength;
      return Response.json({ there, ...there === 10 && { path: `/kept/${nth++}` } });
    } });
    const outbox = await Outbox.open();
    await outbox.send(server.url.origin, "p", { kind: "message", text: "Look", files: Array.from({ length: files }, (_, at) => ({ name: `${at}.txt`, file: new File(["0123456789"], `${at}.txt`) })), conversation: null, after: null });
    const sent = outbox.items().at(-1)!;
    expect([sent.state, typed]).toEqual(["refused", 0]);
    for (const [language, words] of Object.entries(LANGUAGES)) {
      const said = refusedFor(sent, words);
      expect([language, said]).not.toEqual([language, words.why.failed]);
      expect([language, said]).toEqual([language, code !== undefined && CODES.includes(code) ? words.unkept[code as "failed"] : expect.stringContaining(code === undefined ? `HTTP ${status}` : message)]);
    }
    outbox.forget(sent.request);
    await server.stop(true);
  }), { numRuns: 60, examples: [[{ status: 500, code: "no_room", message: "The disk of the PC is full" }, 1, 0], [{ status: 500, code: undefined, message: "" }, 2, 1]] });
}, 20_000);

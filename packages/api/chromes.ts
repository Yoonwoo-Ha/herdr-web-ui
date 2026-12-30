import { type ChromeBegun, ChromeChange, type ChromeComputers, type ChromeOffer, type OwnAnswer, type OwnChrome, type Question } from "../wire/v1.ts";

/** The Chromes of the person's own, as the host has them: which are connected, and whom they let into one. */
export interface Chromes {
  shown(): OwnChrome[];
  /** Those that this PC reaches by itself. */
  computers(): Promise<ChromeComputers["computers"]>;
  /** Which can be connected there. */
  readonly browsers: NonNullable<ChromeComputers["browsers"]>;
  /** Connects that `browser` of a computer, one of those or Chrome, and says how it is called from then on; null where there is no such computer, or `access` has ended by the time that is known. */
  begins(at: string, access: AbortSignal, browser?: string): Promise<string | null>;
  /** One may come by itself, by Ovis's own extension, once this PC is offered to it. */
  readonly extension: boolean;
  offers(): Promise<ChromeOffer>;
  /** False where that one is not offered any more, as where a Chrome has come by it. */
  withdraws(id: string): boolean;
  /** Each says whether there was such a one. The end of one throws where its key could not be forgotten for good: it is connected still. */
  again(id: string): boolean;
  leaves(id: string): boolean;
  forbids(id: string, pane: string): boolean;
  /** No agent may use it for now, or they may again. */
  pauses(id: string, on: boolean): boolean;
  /** Any agent may use it from now on, and nobody is asked. Or they are asked again. */
  opens(id: string, on: boolean): boolean;
  /** What the agent of a pane waits for: whether it may work there. */
  asked(pane: string): Question | undefined;
  /** False where that is not asked any more. */
  answers(question: string, said: OwnAnswer): boolean;
}

const refused = (status: number, code: string, message: string): Response => Response.json({ error: { code, message } }, { status });

/** What is asked of them (/v1/chromes). `types`: whoever may use this PC, and `person`: one of them for sure, who alone changes anything. Null where their `access` has ended before that was done. */
export async function chromesOf(chromes: Chromes, request: Request, types: boolean, person: boolean, access: AbortSignal): Promise<Response | null> {
  if (!(request.method === "GET" ? types : person)) return refused(403, "person_only", "Only a person says that, in a window of Ovis");
  if (request.method === "GET") return Response.json({ computers: await chromes.computers(), browsers: chromes.browsers, ...chromes.extension && { extension: true } } satisfies ChromeComputers, { headers: { "cache-control": "no-store" } });
  if (request.method !== "POST") return refused(405, "method_not_allowed", "Use GET or POST");
  const wanted = ChromeChange.safeParse(await request.json().catch(() => null)).data;
  if (access.aborted) return null;
  if (!wanted) return refused(400, "invalid", "This is no change of a Chrome");
  if (wanted.do === "begin") {
    if (wanted.browser !== undefined && !chromes.browsers.some(({ id }) => id === wanted.browser)) return refused(404, "not_found", "This PC connects no such browser");
    // another PC that has passed this on lets go of it as its device has no access any more
    const asks = AbortSignal.any([access, request.signal]), chrome = await chromes.begins(wanted.at, asks, wanted.browser);
    if (asks.aborted) return null;
    return chrome === null ? refused(404, "not_found", "This PC knows no such computer") : Response.json({ chrome } satisfies ChromeBegun);
  }
  if (wanted.do === "offer") {
    if (!chromes.extension) return refused(404, "not_found", "No Chrome comes to this PC by itself");
    const offer = await chromes.offers();
    return access.aborted ? null : Response.json(offer satisfies ChromeOffer, { headers: { "cache-control": "no-store" } });
  }
  try {
    const done = wanted.do === "forbid" ? chromes.forbids(wanted.chrome, wanted.pane) : wanted.do === "again" ? chromes.again(wanted.chrome) : wanted.do === "pause" || wanted.do === "resume" ? chromes.pauses(wanted.chrome, wanted.do === "pause") : wanted.do === "always" || wanted.do === "asks" ? chromes.opens(wanted.chrome, wanted.do === "always") : wanted.do === "withdraw" ? chromes.withdraws(wanted.chrome) : chromes.leaves(wanted.chrome);
    return done ? new Response(null, { status: 204 }) : refused(404, "not_found", "There is no such Chrome");
  } catch (error) { return refused(500, "failed", error instanceof Error ? error.message : String(error)); }
}

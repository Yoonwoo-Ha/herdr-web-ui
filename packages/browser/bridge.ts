/**
 * What Ovis and its own extension in a person's Chrome say to each other, and all that either knows of the other. The extension comes
 * from Chrome's store, days before or after the Ovis that it speaks with. So each says which versions of this it knows, and they go by
 * the newest that both do. Whatever is to be said otherwise than it stands here is another version: also what a script of a page is
 * given, or answers (page-scripts.ts).
 *
 * The extension comes to the address at which that Ovis shows its settings, and there to `EXTENSION_PATH`. Whoever comes there is
 * nobody at first: a channel is made that only the one with the key of that Ovis can open (mux/relay-e2ee.ts), and in it the extension
 * says who it is (`Hello`). It is welcome where its key is known, or the first time by the secret of an offer. From then on the line
 * goes on (line.ts), over as many such channels as it takes.
 */
import * as z from "zod/mini";
import { signingBytes } from "../crypto/account-records.ts";
import { fromBase64Url, toBase64Url } from "../crypto/base64url.ts";
import { pairFingerprint } from "../protocol/pair-fingerprint.ts";
import { SERVER_ID_PATTERN } from "../protocol/relay-id.ts";
import type { Message } from "./cdp.ts";
import "./field-scripts.ts";
import { isScript, scriptOf } from "./page-scripts.ts";
import "./read-scripts.ts";

/** The versions that are known here, the newest one first. */
export const SPEAKS: readonly number[] = [1];

const name = z.string().check(z.maxLength(60)), version = z.string().check(z.maxLength(40)), base64url = (length: number) => z.string().check(z.regex(new RegExp(`^[A-Za-z0-9_-]{${length}}$`)));
/** Where one end of a line has got to. */
const Heard = z.object({ id: z.string().check(z.maxLength(64)), heard: z.int().check(z.gte(0)) });

/** What the extension says first of all. More may be said in it some day, and nothing in it is ever said otherwise: each version has to read it. */
export const Hello = z.object({
  type: z.literal("hello"), speaks: z.array(z.int()).check(z.minLength(1), z.maxLength(100)),
  /** its public key, and that it has the other half: its signature of this very channel */
  key: base64url(122), proof: base64url(86),
  /** the first time, by which offer it comes */
  secret: z.optional(base64url(22)),
  /** how the person calls the computer that it is on, and what is there */
  name, chrome: version, version, mac: z.boolean(),
  /** the line that it had with this Ovis before, if it has it still */
  line: z.optional(Heard),
});
export type Hello = z.infer<typeof Hello>;
/** Where the PC is reached from outside: a relay, and the name that it has there. The channel is the same, and so is who opens it. */
const ByRelay = z.object({ at: z.string().check(z.maxLength(255), z.regex(/^wss:\/\/[a-z0-9.-]+(?::\d+)?$/)), id: z.string().check(z.regex(SERVER_ID_PATTERN)) });
export type ByRelay = z.infer<typeof ByRelay>;
/** It is one that Ovis knows. `name`: of the PC. `line`: the one from before goes on where it is that, and else a new one begins. A `relay` that cannot be read here is as none: the direct way needs it not. */
const Welcome = z.object({ type: z.literal("welcome"), speaks: z.int(), name, line: Heard, relay: z.catch(z.optional(ByRelay), undefined) });
/** Why not: Ovis does not know it, or not any more (`unknown`), as it may say later too; its offer was used, or is over (`late`); or one of the two is too old for the other (`extension`, `ovis`). */
const Refused = z.object({ type: z.literal("refused"), why: z.enum(["unknown", "late", "extension", "ovis"]) });
export const Answer = z.discriminatedUnion("type", [Welcome, Refused]);
export type Answer = z.infer<typeof Answer>;

/** What the extension says to that before it goes: it does not come again, and nobody has to wait for it. */
export const HEARD = JSON.stringify({ type: "heard" });

/** The version that both know, or which of them is too old. */
export function agreed(speaks: readonly number[], known = SPEAKS): number | "extension" | "ovis" {
  return known.find((one) => speaks.includes(one)) ?? (Math.max(...speaks) < Math.max(...known) ? "extension" : "ovis");
}

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const, SIGNS = { name: "ECDSA", hash: "SHA-256" } as const;
/** `channel`: what both ends of it know of it, and nobody else (channelBinding). */
const proven = (channel: Uint8Array): Uint8Array<ArrayBuffer> => signingBytes([toBase64Url(channel)], "ovis-extension/1");
export const proofOf = async (key: CryptoKey, channel: Uint8Array): Promise<string> => toBase64Url(new Uint8Array(await crypto.subtle.sign(SIGNS, key, proven(channel))));
/** Whether whoever is at the other end of that channel has the other half of the key. */
export async function proves({ key, proof }: Pick<Hello, "key" | "proof">, channel: Uint8Array): Promise<boolean> {
  try {
    const known = await crypto.subtle.importKey("spki", new Uint8Array(fromBase64Url(key)), P256, false, ["verify"]);
    return await crypto.subtle.verify(SIGNS, known, new Uint8Array(fromBase64Url(proof)), proven(channel));
  } catch { return false; }
}

/**
 * What Ovis shows while somebody connects a Chrome to it: the key by which the extension knows this Ovis from then on, and a secret
 * that is good once, and not for long. It stands in the address of the page of Ovis's settings in that Chrome, behind `#`, which a
 * browser tells nobody. The extension reads it there as somebody presses its button.
 */
const Offer = z.object({ v: z.literal(1), key: z.string().check(z.regex(/^[A-Za-z0-9+/]{43}=$/)), secret: base64url(22), name });
export type Offer = z.infer<typeof Offer>;
const OFFERED = "#my-chrome=";
export const offered = (offer: Offer): string => OFFERED + toBase64Url(new TextEncoder().encode(JSON.stringify(offer)));
/** The offer in that address, if there is one; `newer` where this extension is too old for it. */
export function offerIn(address: string): Offer | "newer" | undefined {
  const { hash } = URL.canParse(address) ? new URL(address) : { hash: "" };
  if (!hash.startsWith(OFFERED) || hash.length > 1_000) return undefined;
  let given: { readonly v?: unknown } | null;
  try { given = JSON.parse(new TextDecoder().decode(fromBase64Url(hash.slice(OFFERED.length)))) as typeof given; } catch { return undefined; }
  return Offer.safeParse(given).data ?? (typeof given?.v === "number" && given.v > 1 ? "newer" : undefined);
}

/** What somebody sees of it in both places, to be sure that the one is of the other: a site could show an offer of its own. */
export const codeOf = ({ key, secret }: Offer): Promise<string> => pairFingerprint("my-chrome", secret, key);

const Params = z.record(z.string(), z.unknown());
const Cdp = z.object({ id: z.optional(z.int()), sure: z.optional(z.union([z.int(), z.literal(false)])), method: z.optional(z.string()), params: z.optional(Params), result: z.optional(Params), error: z.optional(z.object({ code: z.optional(z.number()), message: z.string(), data: z.optional(z.unknown()) })), sessionId: z.optional(z.string()) });
/** What holds whenever it is heard there: how a page is to look, what is to be heard of it, and that it closes. All else is done at once, or not at all. */
const HOLDS = /^(?:Emulation\.set|Page\.(?:add|enable|set|startScreencast)|Target\.(?:closeTarget|setAutoAttach)$)/;
export const holds = (method = ""): boolean => HOLDS.test(method);
/**
 * The code by which the extension says that it has just stood still, and has done nothing of what it was asked: nobody may want that any more. A press that its agent
 * has given up, and made once more, would order twice. Ovis says then whether somebody wants it still: it says it again, `sure` by the number of that standstill
 * (`data`), or no more than that it is not (`false`). What comes meanwhile is late too, so that all is done in its order. The clocks of the two need not agree for that.
 */
export const LATE = -32_097;

/** What Ovis says on the line: something for the gate (gate.ts), or that all that stands open there is to close. */
const FromOvis = z.union([z.object({ cdp: Cdp }), z.object({ closes: z.int() })]);
export type FromOvis = { readonly cdp: Message } | { readonly closes: number };
/** What the extension says: something of the gate's; that no page is left there, and whether the person has ended that; that all is closed, as Ovis has said; or that the person disconnects it. */
const FromChrome = z.union([z.object({ cdp: Cdp }), z.object({ empties: z.boolean() }), z.object({ closed: z.int() }), z.object({ leaves: z.literal(true) })]);
export type FromChrome = { readonly cdp: Message } | { readonly empties: boolean } | { readonly closed: number } | { readonly leaves: true };

/** A script goes by its name and what it is given: the extension has its own text of each, and takes none from anybody. */
export const written = (said: FromOvis | FromChrome): string => JSON.stringify(said, (_, value: unknown) => isScript(value) ? value.called : value);
const Named = z.object({ script: z.string(), given: z.unknown() });
/** What Ovis has said, or nothing where this version knows no such thing. */
export function fromOvis(text: string): FromOvis | undefined {
  const said = FromOvis.safeParse(JSON.parse(text)).data;
  if (!said || !("cdp" in said)) return said;
  const { params = {} } = said.cdp;
  for (const at of ["expression", "source", "functionDeclaration"]) {
    const its = Named.safeParse(params[at]).data;
    if (its) params[at] = scriptOf(its.script, its.given);
  }
  return said as FromOvis;
}
export const fromChrome = (text: string): FromChrome | undefined => FromChrome.safeParse(JSON.parse(text)).data as FromChrome | undefined;

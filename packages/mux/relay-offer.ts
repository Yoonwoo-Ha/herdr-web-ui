/**
 * The pairing offer a server shows to a phone: which server it is, the public key to pin, and the
 * relay to reach it through. It travels in the URL fragment (`${appBase}/s/${server_id}/#offer=<base64url JSON>`),
 * which a browser never sends to any server. The path carries the server_id too, so one origin can
 * hold a PWA scope per PC; decodeOffer refuses a URL whose path and payload name different servers.
 */
import { importPublicKey } from "./relay-e2ee.ts";
import { SERVER_ID_PATTERN } from "../protocol/relay-id.ts";
import { isDirectCarrier, isTailnetCarrier, MAX_DIRECT_CARRIERS } from "./relay-mux.ts";
import { fromBase64Url as decodeBase64UrlBytes, toBase64Url as encodeBase64UrlBytes } from "../crypto/base64url.ts";

export { SERVER_ID_PATTERN };

export interface RelayOffer {
  v: 1;
  server_id: string;
  server_public_key: string;
  relay: string;
  /** one-time pairing code, 6 digits */
  code?: string;
  name?: string | undefined;
  /** 1: the PC lets a device that pairs with this code link only once the account service holds its admission */
  admission?: 1;
  /** optional direct carrier hints (Tailscale / private LAN) for direct-first or relay-less code pairing */
  direct?: readonly string[] | undefined;
}

/** A direct carrier suitable for a pairing offer: Tailscale or RFC 1918 LAN, never link-local (cloud metadata). */
export function isOfferDirectCarrier(text: string): boolean {
  return isDirectCarrier(text) && !new URL(text).hostname.startsWith("169.254.");
}

/** Orders offer direct hints: Tailscale carriers first, then private LAN, deduplicated and capped at MAX_DIRECT_CARRIERS. */
export function rankOfferDirectCarriers(carriers: readonly string[]): string[] {
  const unique = [...new Set(carriers.filter(isOfferDirectCarrier))];
  const tailnet = unique.filter(isTailnetCarrier);
  const lan = unique.filter((carrier) => !isTailnetCarrier(carrier));
  return [...tailnet, ...lan].slice(0, MAX_DIRECT_CARRIERS);
}

const MAX_PAYLOAD_CHARS = 2048;
const MAX_NAME_CHARS = 64;
const MAX_RELAY_CHARS = 255;
const OFFER_PREFIX = "#offer=";

export function encodeOffer(offer: RelayOffer, appBase: string): string {
  const checked = validateOffer(offer);
  const base = appBase.replace(/\/+$/, "");
  return `${base}/s/${checked.server_id}/${OFFER_PREFIX}${toBase64Url(JSON.stringify(checked))}`;
}

export function decodeOffer(url: string): RelayOffer | null {
  const parsed = new URL(url);
  if (!parsed.hash.startsWith(OFFER_PREFIX)) return null;
  const payload = parsed.hash.slice(OFFER_PREFIX.length);
  if (payload.length === 0 || payload.length > MAX_PAYLOAD_CHARS) throw new Error("Invalid offer payload length");
  let value: unknown;
  try { value = JSON.parse(fromBase64Url(payload)); }
  catch { throw new Error("Invalid offer payload encoding"); }
  const offer = validateOffer(value);
  const pathId = /\/s\/([^/]+)\/?$/.exec(parsed.pathname)?.[1];
  if (pathId !== offer.server_id) throw new Error("Offer server_id does not match the URL path");
  return offer;
}

export function validateOffer(value: unknown): RelayOffer {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid offer");
  const o = value as Record<string, unknown>;
  if (o.v !== 1) throw new Error("Unsupported offer version");
  if (typeof o.server_id !== "string" || !SERVER_ID_PATTERN.test(o.server_id)) throw new Error("Invalid offer server_id");
  if (typeof o.server_public_key !== "string") throw new Error("Invalid offer server_public_key");
  try { importPublicKey(o.server_public_key); } catch { throw new Error("Invalid offer server_public_key"); }
  if (typeof o.relay !== "string" || !isWssOrigin(o.relay)) throw new Error("Invalid offer relay");
  if (o.code !== undefined && (typeof o.code !== "string" || !/^\d{6}$/.test(o.code))) throw new Error("Invalid offer code");
  if (o.name !== undefined && (typeof o.name !== "string" || o.name.length > MAX_NAME_CHARS)) throw new Error("Invalid offer name");
  if (o.admission !== undefined && o.admission !== 1) throw new Error("Invalid offer admission");
  let direct: string[] | undefined;
  if (o.direct !== undefined) {
    if (!Array.isArray(o.direct) || o.direct.length === 0 || o.direct.length > MAX_DIRECT_CARRIERS) throw new Error("Invalid offer direct");
    const seen = new Set<string>();
    direct = [];
    for (const entry of o.direct) {
      if (typeof entry !== "string" || !isOfferDirectCarrier(entry) || seen.has(entry)) throw new Error("Invalid offer direct");
      seen.add(entry);
      direct.push(entry);
    }
  }
  const offer: RelayOffer = { v: 1, server_id: o.server_id, server_public_key: o.server_public_key, relay: o.relay };
  if (o.code !== undefined) offer.code = o.code as string;
  if (o.name !== undefined) offer.name = o.name as string;
  if (o.admission === 1) offer.admission = 1;
  if (direct !== undefined) offer.direct = direct;
  return offer;
}

/** Only secure origins, without credentials, paths, query, fragments or host lists. */
export function relayEndpoint(input: string, protocol: "wss:" | "https:"): string {
  const url = new URL(input);
  if (url.protocol !== protocol || url.username || url.password || url.search || url.hash
    || url.pathname !== "/" || !/^[a-z0-9.-]+$/i.test(url.hostname) || url.origin.length > MAX_RELAY_CHARS) throw new Error(`Invalid ${protocol} relay origin`);
  return url.origin;
}

export function isWssOrigin(text: string): boolean {
  if (text.length > MAX_RELAY_CHARS) return false;
  try {
    const url = new URL(text);
    return url.protocol === "wss:" && url.origin === text;
  } catch { return false; }
}

function toBase64Url(text: string): string {
  return encodeBase64UrlBytes(new TextEncoder().encode(text));
}

function fromBase64Url(text: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) throw new Error("bad base64url");
  return new TextDecoder("utf-8", { fatal: true }).decode(decodeBase64UrlBytes(text));
}

/**
 * A browser request as a mux HTTP stream names it (transport.ts fetch, openSocket): its target, its method, and the
 * size of a body known before it is read, checked against the PC's request limit.
 */
import { LIMITS_V1 } from "../../../../../packages/mux/relay-mux.ts";
import { utf8Length } from "./relayStreams.ts";

export function knownSize(body: BodyInit | null | undefined): number | undefined {
  if (typeof body === "string") return utf8Length(body);
  if (body instanceof Blob) return body.size;
  if (body instanceof FormData) {
    let size = 0;
    for (const [name, value] of body) size += utf8Length(name) + (typeof value === "string" ? utf8Length(value) : value.size);
    return size;
  }
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return body.byteLength;
  return undefined;
}

export function tooLarge(): TypeError {
  return new TypeError(`Relay request body is over ${LIMITS_V1.max_request_body_bytes} bytes`);
}

export function target(url: string): string {
  const parsed = new URL(url, "https://relay.ovis.invalid");
  return parsed.pathname + parsed.search;
}

export function method(value: string): "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" {
  switch (value) {
    case "GET": case "HEAD": case "POST": case "PUT": case "PATCH": case "DELETE": case "OPTIONS": return value;
    default: throw new TypeError(`Unsupported relay method: ${value}`);
  }
}

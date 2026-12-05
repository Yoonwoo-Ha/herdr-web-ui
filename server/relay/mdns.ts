/**
 * Lightweight RFC 6762 / RFC 6763 mDNS responder and query helper for LAN direct-carrier discovery.
 *
 * Advertises `<server_id>._ovis._tcp.local.` with SRV (direct port), TXT (`v=1`, `id=<server_id>`),
 * and A records for private RFC 1918 LAN IPv4 addresses only (never Tailscale, never link-local
 * `169.254.*` cloud metadata ranges). Any discovered address is only an untrusted hint: Noise NK
 * against the PC's pinned static key still proves identity.
 */
import { createSocket, type Socket } from "node:dgram";
import { SERVER_ID_PATTERN } from "../../shared/relay-id.ts";
import { MAX_DIRECT_CARRIERS } from "../../shared/relay-mux.ts";

export const MDNS_MULTICAST_ADDR = "224.0.0.251";
export const MDNS_PORT = 5353;
export const OVIS_MDNS_SERVICE = "_ovis._tcp.local";
export const MDNS_TTL_SECONDS = 120;
/** How long after a failed bind the advertiser binds again: another responder may hold the port for a while. */
export const MDNS_REBIND_MS = 30_000;

const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_TXT = 16;
const TYPE_SRV = 33;
const TYPE_ANY = 255;
const CLASS_IN = 1;
const CLASS_FLUSH = 0x8001;

/** RFC 1918 private LAN IPv4 only: never Tailscale (100.64/10), loopback (127/8), or link-local (169.254/16). */
export function isMdnsLanIpv4(address: string): boolean {
  const parts = address.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = nums;
  return a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168);
}

function encodeName(name: string): Uint8Array {
  const labels = name.replace(/\.$/, "").split(".").filter(Boolean);
  const parts: number[] = [];
  for (const label of labels) {
    const bytes = new TextEncoder().encode(label);
    if (bytes.length === 0 || bytes.length > 63) throw new Error(`Invalid DNS label: ${label}`);
    parts.push(bytes.length, ...bytes);
  }
  parts.push(0);
  return new Uint8Array(parts);
}

function decodeName(buf: Uint8Array, start: number): { name: string; next: number } | null {
  const labels: string[] = [];
  let offset = start;
  let next = -1;
  let jumps = 0;
  while (offset < buf.length) {
    const len = buf[offset]!;
    if (len === 0) {
      if (next === -1) next = offset + 1;
      return { name: labels.join("."), next };
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.length || ++jumps > 16) return null;
      const pointer = ((len & 0x3f) << 8) | buf[offset + 1]!;
      if (pointer >= buf.length) return null;
      if (next === -1) next = offset + 2;
      offset = pointer;
      continue;
    }
    if ((len & 0xc0) !== 0 || offset + 1 + len > buf.length) return null;
    labels.push(new TextDecoder().decode(buf.subarray(offset + 1, offset + 1 + len)));
    offset += 1 + len;
  }
  return null;
}

function encodeTxt(entries: readonly string[]): Uint8Array {
  const chunks = entries.map((entry) => {
    const bytes = new TextEncoder().encode(entry);
    const out = new Uint8Array(1 + bytes.length);
    out[0] = bytes.length;
    out.set(bytes, 1);
    return out;
  });
  return concatBytes(chunks);
}

function encodeIpv4(address: string): Uint8Array {
  return new Uint8Array(address.split(".").map(Number));
}

function encodeRecord(name: string, type: number, klass: number, ttl: number, rdata: Uint8Array): Uint8Array {
  const encodedName = encodeName(name);
  const out = new Uint8Array(encodedName.length + 10 + rdata.length);
  const view = new DataView(out.buffer);
  out.set(encodedName, 0);
  const o = encodedName.length;
  view.setUint16(o, type);
  view.setUint16(o + 2, klass);
  view.setUint32(o + 4, ttl);
  view.setUint16(o + 8, rdata.length);
  out.set(rdata, o + 10);
  return out;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

export function instanceName(serverId: string): string {
  return `${serverId}.${OVIS_MDNS_SERVICE}`;
}

export function hostName(serverId: string): string {
  return `${serverId}.local`;
}

/** Encodes an mDNS response packet advertising one PC's LAN direct carrier (`ttl = 0` for RFC 6762 goodbye). */
export function encodeMdnsAnnouncement(serverId: string, port: number, addresses: readonly string[], ttl = MDNS_TTL_SECONDS): Uint8Array {
  if (!SERVER_ID_PATTERN.test(serverId)) throw new Error("Invalid server_id");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
  const lan = [...new Set(addresses.filter(isMdnsLanIpv4))].slice(0, MAX_DIRECT_CARRIERS);
  const instance = instanceName(serverId);
  const target = hostName(serverId);
  const targetEncoded = encodeName(target);
  const srvRdata = new Uint8Array(6 + targetEncoded.length);
  const srvView = new DataView(srvRdata.buffer);
  srvView.setUint16(0, 0); // priority
  srvView.setUint16(2, 0); // weight
  srvView.setUint16(4, port);
  srvRdata.set(targetEncoded, 6);

  const records: Uint8Array[] = [
    encodeRecord(OVIS_MDNS_SERVICE, TYPE_PTR, CLASS_IN, ttl, encodeName(instance)),
    encodeRecord(instance, TYPE_SRV, CLASS_FLUSH, ttl, srvRdata),
    encodeRecord(instance, TYPE_TXT, CLASS_FLUSH, ttl, encodeTxt(["v=1", `id=${serverId}`])),
    ...lan.map((address) => encodeRecord(target, TYPE_A, CLASS_FLUSH, ttl, encodeIpv4(address))),
  ];

  const header = new Uint8Array(12);
  const h = new DataView(header.buffer);
  h.setUint16(0, 0); // ID must be 0 in mDNS
  h.setUint16(2, 0x8400); // QR=1, AA=1 (authoritative response)
  h.setUint16(4, 0); // QDCOUNT
  h.setUint16(6, records.length); // ANCOUNT
  h.setUint16(8, 0);
  h.setUint16(10, 0);
  return concatBytes([header, ...records]);
}

/** Encodes an mDNS query packet for `<serverId>._ovis._tcp.local.` (or `_ovis._tcp.local.` when omitted). */
export function encodeMdnsQuery(serverId?: string): Uint8Array {
  const qname = serverId ? encodeName(instanceName(serverId)) : encodeName(OVIS_MDNS_SERVICE);
  const type = serverId ? TYPE_ANY : TYPE_PTR;
  const header = new Uint8Array(12);
  const h = new DataView(header.buffer);
  h.setUint16(2, 0x0000); // standard query
  h.setUint16(4, 1); // QDCOUNT=1
  const question = new Uint8Array(qname.length + 4);
  const q = new DataView(question.buffer);
  question.set(qname, 0);
  q.setUint16(qname.length, type);
  q.setUint16(qname.length + 2, CLASS_IN);
  return concatBytes([header, question]);
}

export interface DecodedQuestion {
  readonly name: string;
  readonly type: number;
}

export interface DecodedMdnsAnnouncement {
  readonly serverId: string;
  readonly port: number;
  readonly addresses: readonly string[];
  readonly ttl: number;
}

/** Decodes DNS questions in an incoming mDNS query packet; returns [] for responses or malformed packets. */
export function decodeMdnsQuestions(packet: Uint8Array): DecodedQuestion[] {
  if (packet.length < 12) return [];
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const flags = view.getUint16(2);
  if ((flags & 0x8000) !== 0) return []; // response, not query
  const qdcount = view.getUint16(4);
  let offset = 12;
  const questions: DecodedQuestion[] = [];
  for (let i = 0; i < qdcount && i < 32; i++) {
    const decoded = decodeName(packet, offset);
    if (!decoded || decoded.next + 4 > packet.length) return questions;
    const type = view.getUint16(decoded.next);
    questions.push({ name: decoded.name.toLowerCase(), type });
    offset = decoded.next + 4;
  }
  return questions;
}

/** Extracts valid Ovis LAN carrier announcements (`ws://<rfc1918-ipv4>:<port>`) from an mDNS response packet. */
export function decodeMdnsAnnouncements(packet: Uint8Array): DecodedMdnsAnnouncement[] {
  if (packet.length < 12) return [];
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const flags = view.getUint16(2);
  if ((flags & 0x8000) === 0) return []; // query, not response
  const qdcount = view.getUint16(4);
  const totalRecords = view.getUint16(6) + view.getUint16(8) + view.getUint16(10);
  let offset = 12;
  for (let i = 0; i < qdcount && i < 32; i++) {
    const decoded = decodeName(packet, offset);
    if (!decoded || decoded.next + 4 > packet.length) return [];
    offset = decoded.next + 4;
  }
  const srvs = new Map<string, { target: string; port: number; ttl: number }>();
  const addrsByHost = new Map<string, string[]>();
  for (let i = 0; i < totalRecords && i < 128; i++) {
    const decoded = decodeName(packet, offset);
    if (!decoded || decoded.next + 10 > packet.length) break;
    const name = decoded.name.toLowerCase();
    const type = view.getUint16(decoded.next);
    const ttl = view.getUint32(decoded.next + 4);
    const rdlength = view.getUint16(decoded.next + 8);
    const rdataStart = decoded.next + 10;
    if (rdataStart + rdlength > packet.length) break;
    if (type === TYPE_SRV && rdlength >= 6) {
      const port = view.getUint16(rdataStart + 4);
      const target = decodeName(packet, rdataStart + 6);
      if (target && port >= 1 && port <= 65535) {
        const suffix = `.${OVIS_MDNS_SERVICE}`;
        if (name.endsWith(suffix)) {
          const id = name.slice(0, -suffix.length);
          if (SERVER_ID_PATTERN.test(id)) srvs.set(id, { target: target.name.toLowerCase(), port, ttl });
        }
      }
    } else if (type === TYPE_A && rdlength === 4 && ttl > 0) {
      const ip = `${packet[rdataStart]}.${packet[rdataStart + 1]}.${packet[rdataStart + 2]}.${packet[rdataStart + 3]}`;
      if (isMdnsLanIpv4(ip)) {
        const list = addrsByHost.get(name) ?? [];
        if (!list.includes(ip) && list.length < MAX_DIRECT_CARRIERS) list.push(ip);
        addrsByHost.set(name, list);
      }
    }
    offset = rdataStart + rdlength;
  }
  const found: DecodedMdnsAnnouncement[] = [];
  for (const [serverId, srv] of srvs) {
    if (srv.ttl === 0) continue;
    const addresses = addrsByHost.get(srv.target) ?? [];
    if (addresses.length > 0) found.push({ serverId, port: srv.port, addresses, ttl: srv.ttl });
  }
  return found;
}

/** Converts decoded mDNS announcements for `serverId` into canonical `ws://<ip>:<port>` direct carriers. */
export function mdnsCarriersFor(packet: Uint8Array, serverId: string): string[] {
  const out: string[] = [];
  for (const entry of decodeMdnsAnnouncements(packet)) {
    if (entry.serverId !== serverId) continue;
    for (const address of entry.addresses) {
      const carrier = `ws://${address}:${entry.port}`;
      if (!out.includes(carrier)) out.push(carrier);
    }
  }
  return out.slice(0, MAX_DIRECT_CARRIERS);
}

/** Advertises this PC's direct carrier over LAN multicast mDNS. Fails gracefully in restricted sandboxes. */
export class DirectMdnsAdvertiser {
  private socket: Socket | undefined;
  private state: { readonly port: number; readonly addresses: readonly string[] } | null = null;
  private stopped = false;

  constructor(private readonly serverId: string, private readonly port = MDNS_PORT, private readonly multicastAddr = MDNS_MULTICAST_ADDR,
    private readonly rebind: (again: () => void) => void = (again) => { setTimeout(again, MDNS_REBIND_MS).unref(); }) {}

  update(port: number, addresses: readonly string[]): void {
    if (this.stopped) return;
    const lan = [...new Set(addresses.filter(isMdnsLanIpv4))].slice(0, MAX_DIRECT_CARRIERS);
    if (lan.length === 0) {
      this.sendGoodbye();
      this.state = null;
      return;
    }
    this.state = { port, addresses: lan };
    if (!this.socket) this.open();
    else this.announce();
  }

  private open(): void {
    try {
      const socket = createSocket({ type: "udp4", reuseAddr: true });
      this.socket = socket;
      let bound = false;
      socket.on("error", () => {
        // multicast may be unavailable in containers or restricted hosts; a bind that failed is not kept as the
        // advertiser's socket, so it binds again later instead of announcing from a socket that never listens
        if (bound || this.socket !== socket) return;
        try { socket.close(); } catch {}
        this.socket = undefined;
        this.rebind(() => { if (!this.stopped && !this.socket && this.state) this.open(); });
      });
      socket.on("message", (msg, rinfo) => {
        if (this.stopped || !this.state) return;
        const questions = decodeMdnsQuestions(new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength));
        const mine = instanceName(this.serverId);
        const host = hostName(this.serverId);
        if (questions.some((q) => q.name === OVIS_MDNS_SERVICE || q.name === mine || q.name === host)) {
          // RFC 6762 §5.5: a one-shot query from a non-mDNS port expects a unicast reply back to the sender
          if (rinfo.port !== this.port) this.announce(rinfo.port, rinfo.address);
          else this.announce();
        }
      });
      socket.bind(this.port, () => {
        bound = true;
        if (this.stopped || this.socket !== socket) { try { socket.close(); } catch {} return; }
        if (this.multicastAddr !== "127.0.0.1") {
          try { socket.addMembership(this.multicastAddr); } catch {}
          try { socket.setMulticastTTL(255); } catch {}
          try { socket.setMulticastLoopback(true); } catch {}
        }
        this.announce();
      });
    } catch {
      this.socket = undefined;
    }
  }

  private announce(targetPort = this.port, targetAddr = this.multicastAddr): void {
    if (!this.socket || !this.state) return;
    try {
      const packet = encodeMdnsAnnouncement(this.serverId, this.state.port, this.state.addresses, MDNS_TTL_SECONDS);
      this.socket.send(packet, targetPort, targetAddr);
    } catch {}
  }

  /** Actual bound UDP port (useful when tests bind port 0). */
  get boundPort(): number | null {
    try { return this.socket?.address().port ?? null; } catch { return null; }
  }

  private sendGoodbye(): void {
    if (!this.socket || !this.state) return;
    try {
      const packet = encodeMdnsAnnouncement(this.serverId, this.state.port, this.state.addresses, 0);
      this.socket.send(packet, this.port, this.multicastAddr);
    } catch {}
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.sendGoodbye();
    this.state = null;
    const socket = this.socket;
    this.socket = undefined;
    try { socket?.close(); } catch {}
  }
}

/** Queries LAN mDNS for `<serverId>._ovis._tcp.local.` and returns any discovered `ws://<ip>:<port>` hints within `timeoutMs`. */
export function discoverDirectMdns(serverId: string, options: { timeoutMs?: number; port?: number; multicastAddr?: string; signal?: AbortSignal } = {}): Promise<string[]> {
  if (!SERVER_ID_PATTERN.test(serverId) || options.signal?.aborted) return Promise.resolve([]);
  const timeoutMs = options.timeoutMs ?? 500;
  const port = options.port ?? MDNS_PORT;
  const multicastAddr = options.multicastAddr ?? MDNS_MULTICAST_ADDR;
  return new Promise<string[]>((resolve) => {
    const found = new Set<string>();
    let done = false;
    let socket: Socket | undefined;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", finish);
      try { socket?.close(); } catch {}
      resolve([...found].slice(0, MAX_DIRECT_CARRIERS));
    };
    const timer = setTimeout(finish, timeoutMs);
    options.signal?.addEventListener("abort", finish, { once: true });
    try {
      socket = createSocket({ type: "udp4", reuseAddr: true });
      socket.on("error", finish);
      socket.on("message", (msg) => {
        for (const carrier of mdnsCarriersFor(new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength), serverId)) {
          found.add(carrier);
        }
        if (found.size > 0) finish();
      });
      socket.bind(0, () => {
        if (done || !socket) return;
        try {
          const query = encodeMdnsQuery(serverId);
          socket.send(query, port, multicastAddr);
        } catch { finish(); }
      });
    } catch {
      finish();
    }
  });
}

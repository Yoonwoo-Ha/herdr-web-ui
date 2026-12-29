/** The asking side of LAN mDNS, as a phone's app does it: what mdns.test.ts reads the PC's announcements with. */
import { createSocket, type Socket } from "node:dgram";
import { SERVER_ID_PATTERN } from "../../../packages/protocol/relay-id.ts";
import { MAX_DIRECT_CARRIERS } from "../../../packages/mux/relay-mux.ts";
import {
  CLASS_IN, concatBytes, decodeName, encodeName, instanceName, isMdnsLanIpv4, MDNS_MULTICAST_ADDR, MDNS_PORT, OVIS_MDNS_SERVICE,
  TYPE_A, TYPE_PTR, TYPE_SRV,
} from "./mdns.ts";

const TYPE_ANY = 255;

export interface DecodedMdnsAnnouncement {
  readonly serverId: string;
  readonly port: number;
  readonly addresses: readonly string[];
  readonly ttl: number;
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

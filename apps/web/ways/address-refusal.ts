import { BlockList, isIP } from "node:net";

/** Built when the ways check an address. The demo uses the same scripted PCs without pairing devices. */
function forbidden(): BlockList {
  const NEVER = new BlockList();
  for (const [net, bits] of [["0.0.0.0", 8], ["169.254.0.0", 16], ["224.0.0.0", 4], ["255.255.255.255", 32]] as const) NEVER.addSubnet(net, bits, "ipv4");
  for (const [net, bits] of [["::", 128], ["fe80::", 10], ["ff00::", 8]] as const) NEVER.addSubnet(net, bits, "ipv6");
  return NEVER;
}
let never: BlockList | undefined;

/**
 * Why POST /api/machines/address takes no such address or code, null where it goes on to ask that PC. The ways' PC answers
 * by it, and the real one is held to the same in apps/host/services/machines/address-pc.contract.test.ts. A name is not
 * looked up: here every name is a PC's. No code at all goes on: that PC says whether it needs one.
 */
export function addressRefusal(address: unknown, code: unknown): "address" | "code" | "target" | null {
  if (typeof address !== "string" || address.length > 2048 || !URL.canParse(address.trim())) return "address";
  const { protocol, hostname, username, password, pathname, search, hash } = new URL(address.trim());
  if (protocol !== "https:" && !(protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(hostname))) return "address";
  if (username || password || search || hash || (pathname !== "/" && pathname !== "")) return "address";
  if (code !== undefined && (typeof code !== "string" || !/^(\d{6})?$/.test(code.trim()))) return "code";
  const host = hostname.replace(/^\[|\]$/g, ""), family = isIP(host);
  return family !== 0 && (never ??= forbidden()).check(host, family === 4 ? "ipv4" : "ipv6") ? "target" : null;
}

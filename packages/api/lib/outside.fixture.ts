import { type Mock, spyOn } from "bun:test";
import { names } from "./outside.ts";

/** For tests that stand in for a push service by `fetch` alone: its name, which nobody has, leads to an address on the internet. */
export const leadsOut = (): Mock<typeof names.resolve> => spyOn(names, "resolve").mockImplementation(async () => [{ address: "142.250.1.7", family: 4 }]);

/** The address that a request was for: it goes to the one where the name leads, with the name beside it. Any other request says where it goes. */
export function meant(to: string, init?: Pick<RequestInit, "headers">): string {
  const url = new URL(to), host = new Headers(init?.headers).get("host");
  if (host !== null) url.host = host;
  return url.href;
}

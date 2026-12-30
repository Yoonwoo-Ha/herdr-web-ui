/**
 * Whether an address is in a network of the person's own. A Chrome is connected to no other: whoever it is connected to may open pages
 * in it, signed in as its person is, and any site of the internet could say that it is an Ovis.
 */
import { sites } from "../../packages/browser/sites.ts";
import { EXTENSION_PATH } from "../../packages/protocol/browser-control.ts";

/** An address has so long to answer. */
const ANSWERS_MS = 4_000;

/**
 * Where that address answers from. Chrome goes there only if it is where it is asked to be, and says no more of it. By http a name of the
 * internet may lead here now, and elsewhere a moment later. By https whoever answers has shown that the name is theirs.
 */
export async function whereIs(at: string, fetches: (address: URL, how: RequestInit) => Promise<unknown> = fetch): Promise<"near" | "public" | "silent"> {
  const answers = (targetAddressSpace: "local" | "loopback" | "public"): Promise<boolean> => fetches(new URL(EXTENSION_PATH, at), { mode: "no-cors", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(ANSWERS_MS), targetAddressSpace } as RequestInit).then(() => true, () => false);
  const [local, loopback, open] = await Promise.all([answers("local"), answers("loopback"), answers("public")]);
  if (open) return "public";
  if (!local && !loopback) return "silent";
  return new URL(at).protocol === "http:" && !sites().near(at) ? "public" : "near";
}

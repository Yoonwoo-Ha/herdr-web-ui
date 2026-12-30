import { download } from "../way.ts";
import { t } from "./words.ts";

/** Puts the file at `url` on this device, and says over the page that it comes and what became of that. */
export async function downloadTold(url: string): Promise<void> {
  const toast = await import("../toast.tsx").catch(() => null);
  const n = toast?.say(t.downloading, "works");
  const end = await download!(url);
  // the device shows that itself
  if (end === null) { if (n !== undefined) toast?.unsay(n); } else toast?.say(t.downloaded[end], end === "saved" ? "done" : end === "again" ? "plain" : "failed");
}

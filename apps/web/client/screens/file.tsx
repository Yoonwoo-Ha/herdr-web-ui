import { Awaited } from "../awaited.tsx";
import { thingAt } from "../box/open.ts";
import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";

const usePage = later(() => import("./file-page.tsx"));

/** The path, and the line behind it, in such an address. */
export const fileIn = (at: string): string => decodeURIComponent(thingAt(at).slice("file/".length));

/** A file in a page of its own. */
export function FileScreen(props: ScreenProps) {
  const part = usePage();
  return part ? <part.FilePage {...props} /> : <main className="grid h-full place-items-center bg-panel"><Awaited part={usePage} /></main>;
}

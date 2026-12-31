import { Globe } from "lucide-react";
import { useEffect, useState } from "react";
import { HeldPages as Told, type HeldPages as Pages } from "../../../../packages/wire/v1.ts";
import { BROWSER } from "../box/open.ts";
import type { PcView } from "../pc.ts";
import { linkTo, pcOf } from "../pcs.ts";
import { use } from "../used.ts";
import { fetch } from "../way.ts";
import { t } from "../words.ts";
import { Behind, ROW, SIGN } from "./rows.tsx";

/** The web pages of a PC that a person has though their panes are gone. What they are is told to nobody who only watches, and so not with all the rest. */
export function HeldPages({ pc, chosen, look }: { pc: PcView; chosen: string | undefined; look: string }) {
  const ids = pcOf(pc)?.pages?.map(({ id }) => id) ?? [], live = pc.connection === "live", [known, setKnown] = useState<Pages["pages"]>([]);
  // nothing tells of a page that goes to another address: it is asked again as somebody comes from there
  useEffect(() => {
    if (!live) return;
    const over = new AbortController();
    fetch(`${pc.address}/v1/pages`, { method: "POST", signal: over.signal }).then(async (answer) => { if (answer.ok) setKnown(Told.parse(await answer.json()).pages); }).catch(() => {});
    return () => over.abort();
  }, [pc.address, live, ids.join(" "), chosen]);
  return <ul>{ids.map((id) => {
    const page = known.find((one) => one.id === id), site = page?.url.replace(/^https?:\/\//i, "").replace(/\/.*$/s, ""), lit = chosen === `${pc.address}|${id}`;
    return <li key={id}><a {...use("list_page")} href={linkTo(pc, id, BROWSER)} title={page?.url} aria-current={lit ? "page" : undefined} className={`${ROW} ${look} min-h-7 text-text`}>
      <span className={SIGN}><Globe size={15} className="flex-none text-dim" /></span><span className="min-w-0 truncate leading-5">{page?.title || site || t.webPage}</span><Behind lit={lit}>{page?.title && site}</Behind>
    </a></li>;
  })}</ul>;
}

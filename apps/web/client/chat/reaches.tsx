import { type ReactNode, useCallback, useMemo, useState, useSyncExternalStore } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { addressOf, linkToFile, pictureOf, refusalOf, urlOf } from "../box/files.ts";
import { settings, subscribeSettings } from "../settings.ts";
import { sessionAt } from "../box/session.ts";
import { isLocalPage } from "../box/pages.ts";
import type { PcView } from "../pc.ts";
import { fetch } from "../way.ts";
import { BoxAddress } from "./linked.tsx";
import { Live, PictureAddress } from "./markdown.tsx";
import { ChatNames, isFound, Names } from "./names.ts";

/** The names in the chats that were open last, which stand there as they did when somebody comes back. */
const known = new Map<string, Names>(), MOST = 20;
let turns = 0;
function namesOf(pc: string, pane: string, folder: string): Names {
  const key = `${pc}|${pane}|${folder}`, names = known.get(key) ?? new Names(async (name) => {
    // as a press asks, but one byte of a file that is there tells it
    const answer = await fetch(urlOf(pc, pane, name, { named: name }), { headers: { range: "bytes=0-0" } }), said = answer.ok ? {} : await refusalOf(answer);
    if (answer.ok) void answer.body?.cancel().catch(() => {});
    return isFound(answer.status, said);
  });
  known.delete(key);
  known.set(key, names);
  if (known.size > MOST) known.delete(known.keys().next().value!);
  return names;
}

/** What is said in a pane leads to its files and pages. A device that may only watch is given no files. */
export function Reaches({ pc, pane: { id, folder, status, background, since }, children }: { pc: PcView; pane: Pane; children: ReactNode }) {
  const { address, watch } = pc, live = pc.connection === "live", works = status === "working" && !background;
  const target = useSyncExternalStore(subscribeSettings, () => settings.webLinks);
  const box = useCallback((named: string, whole?: boolean): string | null => {
    if (!whole && isLocalPage(named) && target === "tab") return sessionAt(named, address);
    return watch && (whole || !isLocalPage(named)) ? null : (whole ? linkToFile : addressOf)(pc, id, named);
  }, [address, id, watch, target]);
  const picture = useCallback((named: string): string | null => watch ? null : pictureOf(address, id, named), [address, id, watch]);
  // what no file was called is asked again once a turn is over, or somebody comes back to the chat
  const [was, setWas] = useState({ works, since, ended: 0 });
  if (was.works !== works || was.since !== since) setWas({ works, since, ended: works ? was.ended : was.ended + 1 });
  const names = useMemo(() => watch ? null : { names: namesOf(address, id, folder), turn: live ? turns += 1 : null }, [address, id, folder, watch, live, was.ended]);
  return <BoxAddress.Provider value={box}><PictureAddress.Provider value={picture}><ChatNames.Provider value={names}><Live.Provider value={live}>{children}</Live.Provider></ChatNames.Provider></PictureAddress.Provider></BoxAddress.Provider>;
}

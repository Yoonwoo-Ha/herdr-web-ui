import { type ReactNode, useEffect, useState } from "react";
import { letGo, typeAhead } from "../keys-ahead.ts";
import { later } from "../later.ts";
import { uuid } from "../outbox.ts";
import type { PcView } from "../pc.ts";
import { screenAt } from "../way.ts";
import { t } from "../words.ts";
import { Failed } from "./tabs.tsx";

/** What makes them comes after the first picture. */
export const useSpaces = later(() => import("./new-space.tsx"));

/** What the "+" of the list does: a shell in a workspace of its own, at once. */
export interface NewSpace { start: (pc: PcView, /** What is typed is taken already, as this. */ given?: string) => void; /** One is on its way there. */ busy: (pc: PcView) => boolean; /** What went wrong. */ said: ReactNode }

/** Held by the app, so that it goes on while the list is folded or another PC is looked at. `part` is drawn anywhere. */
export function usePlus(pcs: readonly PcView[], chosen: string | undefined): NewSpace & { part: ReactNode } {
  const spaces = useSpaces(), [now, tell] = useState<NewSpace | null>(null), [lost, setLost] = useState(false);
  /** Pressed before it was here. Whoever went elsewhere since is not led away. */
  const [asked, ask] = useState<{ address: string; from: string; as: string } | null>(null);
  useEffect(() => {
    const isHere = asked?.from === screenAt(location.href);
    if (!asked || (isHere && !now)) return;
    ask(null);
    const pc = pcs.find(({ address }) => address === asked.address);
    if (now && pc && isHere) now.start(pc, asked.as); else letGo(asked.as);
  });
  const early: NewSpace = {
    start: ({ address }) => {
      setLost(false);
      const as = uuid();
      ask({ address, from: screenAt(location.href), as });
      typeAhead(as);
      useSpaces.get().catch(() => { letGo(as); ask(null); setLost(true); });
    },
    busy: ({ address }) => asked?.address === address,
    said: lost && <Failed why={t.connection.lost} onClose={() => setLost(false)} />,
  };
  return { ...now ?? early, part: spaces && <spaces.NewSpaces {...{ pcs, chosen, tell }} /> };
}

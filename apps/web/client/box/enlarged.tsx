import { useEffect, useRef, useState } from "react";
import { Viewer } from "../chat/picture.tsx";
import type { BoxProps, Neighbour } from "./frame.tsx";
import { nameOf, urlOf } from "./files.ts";
import { useAddress } from "./use-address.ts";

/**
 * The picture of a box over the whole window, as one of a chat is, from which one goes on to those of the other tabs.
 * `src` is what the box shows, the picture `own` of `all`; the tab of the one that was seen last is in sight once it is closed.
 */
export function Enlarged({ pc, src, own, all, close }: Pick<BoxProps, "pc"> & { src: string; own: Neighbour; all: readonly Neighbour[]; close: (last: Neighbour) => void }) {
  const [id, setId] = useState(own.id), [bad, setBad] = useState<readonly number[]>([]), there = all.filter((one) => !bad.includes(one.id)), n = there.findIndex((one) => one.id === id), one = there[n] ?? own;
  const url = urlOf(pc.address, one.pane.id, one.path), found = useAddress(url, one), come = one.id === own.id ? src : found;
  // until the next one is known the one before stands there
  const last = useRef(src);
  useEffect(() => { if (come) last.current = come; }, [come]);
  const go = (by: number): void => { const next = there[(n + by + there.length) % there.length]; if (next) setId(next.id); };
  /** It is gone, or the browser cannot draw it: it is passed over. */
  const lost = (): void => { if (one.id === own.id) return close(own); setBad([...bad, one.id]); setId((there[n + 1] ?? there[n - 1] ?? own).id); };
  useEffect(() => { if (come === null) lost(); }, [come]);
  return <Viewer src={come ?? last.current} name={nameOf(one.path)} file={urlOf(pc.address, one.pane.id, one.path, { download: "" })} {...there.length > 1 && { nearby: { n: n + 1, all: there.length, go } }} lost={lost} close={() => close(one)} />;
}

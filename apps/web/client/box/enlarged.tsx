import { useEffect, useRef, useState } from "react";
import { type Beside, Viewer } from "../chat/picture.tsx";
import { address } from "../way.ts";
import type { BoxProps, Neighbour } from "./frame.tsx";
import { nameOf, urlOf } from "./files.ts";

/** Where the browser finds the files at `urls` by themselves, each asked for once and kept as long as this stands: null where there is no way to it. */
function useSources(urls: readonly string[]): (url: string) => string | null | undefined {
  const [made, setMade] = useState<ReadonlyMap<string, string | null>>(new Map()), asked = useRef(new Set<string>()), over = useRef<AbortController>(null);
  useEffect(() => {
    const stop = over.current = new AbortController(), all = asked.current;
    return () => { stop.abort(); all.clear(); setMade(new Map()); };
  }, []);
  useEffect(() => {
    if (address) for (const url of urls) {
      if (asked.current.has(url)) continue;
      asked.current.add(url);
      const { signal } = over.current!, show = (found: string | null): void => { if (!signal.aborted) setMade((all) => new Map(all).set(url, found)); };
      address(url, signal).then(show, () => show(null));
    }
  }, [urls.join("\n")]);
  return (url) => address ? made.get(url) : url;
}

/**
 * The picture of a box over the whole window, as one of a chat is, from which one goes on to those of the other tabs.
 * `src` is what the box shows, the picture `own` of `all`; the tab of the one that was seen last is in sight once it is closed.
 */
export function Enlarged({ pc, src, own, all, close }: Pick<BoxProps, "pc"> & { src: string; own: Neighbour; all: readonly Neighbour[]; close: (last: Neighbour) => void }) {
  const [id, setId] = useState(own.id), [bad, setBad] = useState<readonly number[]>([]), there = all.filter((one) => !bad.includes(one.id)), n = there.findIndex((one) => one.id === id), one = there[n] ?? own;
  const at = ({ pane, path }: Neighbour, more?: Record<string, string>): string => urlOf(pc.address, pane.id, path, more), sources = useSources([one, there[n + 1], there[n - 1]].flatMap((one) => one && one.id !== own.id ? [at(one)] : []));
  const sourceOf = (one: Neighbour): string | null | undefined => one.id === own.id ? src : sources(at(one)), come = sourceOf(one);
  // until the next one is known the one before stands there
  const last = useRef(src);
  useEffect(() => { if (come) last.current = come; }, [come]);
  const go = (by: number): void => { const next = there[(n + by + there.length) % there.length]; if (next) setId(next.id); };
  const beside = (by: number): Beside | undefined => { const one = there[n + by], src = one && (sourceOf(one) ?? (by === 0 ? last.current : undefined)); return src ? { key: one!.id, src, name: nameOf(one!.path) } : undefined; };
  /** It is gone, or the browser cannot draw it: it is passed over. */
  const lost = (by: number): void => {
    const far = there[n + by] ?? own;
    if (far.id === own.id) { if (by === 0) close(own); return; }
    setBad((bad) => [...bad, far.id]);
    if (by === 0) setId((there[n + 1] ?? there[n - 1] ?? own).id);
  };
  useEffect(() => { if (come === null) lost(0); }, [come, one.id]);
  return <Viewer id={one.id} src={come ?? last.current} name={nameOf(one.path)} file={at(one, { download: "" })} {...there.length > 1 && { nearby: { n: n + 1, all: there.length, go, beside } }} lost={lost} close={() => close(one)} />;
}

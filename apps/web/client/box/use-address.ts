import { useEffect, useState } from "react";
import { address } from "../way.ts";

/** Where the browser finds the file at `url` by itself: undefined until that is known, null where there is no way to it, until it was `read` again. */
export function useAddress(url: string, read: unknown): string | null | undefined {
  const [made, setMade] = useState<string | null>(), [tries, setTries] = useState(0);
  useEffect(() => { if (made === null) setTries(tries + 1); }, [read]);
  useEffect(() => {
    if (!address) return;
    const over = new AbortController(), show = (found: string | null): void => { if (!over.signal.aborted) setMade(found); };
    address(url, over.signal).then(show, () => show(null));
    return () => { over.abort(); setMade(undefined); };
  }, [url, tries]);
  return address ? made : url;
}

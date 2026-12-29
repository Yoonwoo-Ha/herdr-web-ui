import { useEffect, useState } from "react";
import type { PcView } from "../pc.ts";
import { documentsIn, lostBy, namedIn } from "./files.ts";

/** Files below `folder` by their paths from there, the likeliest first, or why nobody knows. */
interface FoundIn { of: string; folder: string; files: readonly string[] | string; /** Not all documents were looked at, but so many. */ first?: number | undefined; /** When each document was written. */ changed?: ReadonlyMap<string, number> | undefined }

/**
 * What has these `words` in its name below the folder, or of its `documents` all that have them in their path, once somebody has typed
 * them: until then what was found before, or null at first. `plain`: without what begins with a dot. It is read anew with another `again`.
 */
export function useNamed(pc: PcView, pane: string, folder: string, words: string, plain: boolean, documents = false, ...again: unknown[]): FoundIn | null {
  const [found, setFound] = useState<FoundIn | null>(null);
  useEffect(() => {
    if (!words && !documents) return;
    const over = new AbortController(), tell = (files: FoundIn["files"], first?: number, changed?: FoundIn["changed"]): void => { if (!over.signal.aborted) setFound({ of: words, folder, files, first, changed }); };
    const asked = documents ? () => documentsIn(pc.address, pane, folder, plain, over.signal).then((all) => typeof all === "string" ? tell(all) : tell(all.files.filter((path) => path.normalize("NFC").toLowerCase().includes(words.normalize("NFC").toLowerCase())), all.more ? all.files.length : undefined, all.changed))
      : () => namedIn(pc.address, pane, folder, words, plain, over.signal).then((files) => tell(files));
    const wait = setTimeout(() => void asked().catch((error: unknown) => tell(lostBy(pc, error))), words ? 150 : 0);
    return () => { clearTimeout(wait); over.abort(); };
  }, [pc.address, pane, folder, words, plain, documents, ...again]);
  return found;
}

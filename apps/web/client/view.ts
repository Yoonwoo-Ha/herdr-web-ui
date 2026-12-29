import { useEffect, useRef } from "react";
import { Viewing } from "../../../packages/wire/v1.ts";
import { within } from "./outbox.ts";
import { fetch } from "./way.ts";

/** The command whose view the page led to by itself, by its request: who was led there is led back. */
export const brought: { by: string | null } = { by: null };

/** So many looks in a row may fail before it is given up. */
const LOOK_MS = 1_000, PATIENCE_MS = 5_000, FAILS = 20;
/** Is told once the view that the command `request` opened in the terminal of the pane at `at` is closed there, and whether somebody has written there since. Asked only while somebody `looks`. */
export function useViewEnds(at: string, request: string | undefined, looks: boolean, over: (request: string, written: boolean) => void): void {
  const told = useRef(over);
  told.current = over;
  useEffect(() => {
    if (!request || !looks) return;
    const left = new AbortController();
    let timer: ReturnType<typeof setTimeout>, closed = 0, fails = 0;
    const look = async (): Promise<void> => {
      const now = await fetch(`${at}/view`, { signal: within(PATIENCE_MS, left.signal) }).then(async (answer) => answer.ok ? Viewing.safeParse(await answer.json()).data : answer.status === 404 ? null : undefined).catch(() => undefined);
      // nobody can tell, or its PC does not know how
      if (left.signal.aborted || now === null) return;
      fails = now ? 0 : fails + 1;
      if (fails === FAILS) return;
      // a program that draws itself anew may look like one that is back
      closed = now?.view === false ? closed + 1 : 0;
      if (now?.draft || closed === 2) told.current(request, now?.draft === true); else timer = setTimeout(() => void look(), LOOK_MS);
    };
    timer = setTimeout(() => void look(), LOOK_MS);
    return () => { left.abort(); clearTimeout(timer); };
  }, [at, request, looks]);
}

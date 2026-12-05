import { basename } from "node:path";
import { plain } from "./claude-subagents.ts";
import { claudeLastTurnEnd, claudeTranscriptStart, type ClaudeTurnEnd } from "./claude-transcript.ts";

/** how long before the working event that a turn began the transcript it writes may be: the prompt is written first */
const START_SLACK_MS = 5000;

/**
 * Where a turn began: in the session's transcript, by the file and its size then; or, with no live session to read
 * then, when it began and when the pane last rested, until a transcript that began for it is found (`looked`: the file
 * state last found not to be it).
 */
type Mark = { path: string; id: string; from: number; read: number } | { path: null; since: number; rested: number | null; looked: string | null };

export interface ClaudeTurnEndsDeps {
  /** the pane's Claude session and its transcript (ClaudeSubagentStatus.sessionOf) */
  session: (paneId: string) => { path: string; live: boolean } | null;
  sessionId: (paneId: string) => string | null;
  /** another agent runs its Claude in the pane (OmO, GJC): that agent's record tells the turns there */
  wrapped: (paneId: string) => boolean;
  now: () => number;
}

/**
 * How each Claude pane's turn ended, which herdr does not say: a turn that stopped on an API error rests as one that
 * answered does. The end is read from the turn's part of the session's transcript: what it gained since herdr read the
 * pane at work, or the whole of a transcript found later that began for the turn. The hub (server/core/status.ts)
 * tells what is found.
 */
export class ClaudeTurnEnds {
  private readonly looked = new Map<string, Mark>();
  private readonly restedAt = new Map<string, number>();

  constructor(private readonly deps: ClaudeTurnEndsDeps) {}

  /** herdr reads the pane at work as a Claude: its turn's end is read from here on. */
  began(paneId: string): void {
    const session = this.deps.session(paneId);
    const file = session?.live === true ? plain(session.path) : null;
    this.looked.set(paneId, session === null || file === null
      ? { path: null, since: this.deps.now(), rested: this.restedAt.get(paneId) ?? null, looked: null }
      : { path: session.path, id: file.id, from: file.size, read: file.size });
  }

  /** No Claude's turn is in the pane. */
  forget(paneId: string): void {
    this.looked.delete(paneId);
    this.restedAt.delete(paneId);
  }

  /** herdr reads the pane at rest: a transcript begun no later than this is not a later turn's. */
  rested(paneId: string): void {
    this.restedAt.set(paneId, this.deps.now());
  }

  /** a turn of the pane's is still to be read to its end */
  open(paneId: string): boolean {
    return this.looked.has(paneId);
  }

  /** The turn answered: nothing more of it is read. */
  settled(paneId: string): void {
    this.looked.delete(paneId);
  }

  /** What the turn's part of the transcript says of its end, read anew each time the transcript grew; `null` when it did not. */
  rest(paneId: string): ClaudeTurnEnd {
    let mark = this.looked.get(paneId);
    if (mark === undefined || this.deps.wrapped(paneId)) return null;
    const session = this.deps.session(paneId);
    if (session?.live !== true) return null;
    if (mark.path === null) {
      const found = basename(session.path, ".jsonl") === this.deps.sessionId(paneId) ? plain(session.path) : null;
      const looked = found === null ? null : `${session.path}\0${found.id}\0${found.size}`;
      if (found === null || looked === mark.looked) return null;
      const began = claudeTranscriptStart(session.path, found);
      if (began === null || began < mark.since - START_SLACK_MS || (mark.rested !== null && began <= mark.rested)) { mark.looked = looked; return null; }
      mark = { path: session.path, id: found.id, from: 0, read: 0 };
      this.looked.set(paneId, mark);
    }
    const file = session.path === mark.path ? plain(mark.path) : null;
    if (file === null || file.id !== mark.id || file.size <= mark.read) return null;
    const end = claudeLastTurnEnd(mark.path, file, mark.from);
    mark.read = file.size;
    return end;
  }

  /** The pane goes by another ID: what is kept of its turn goes with it. */
  moved(from: string, to: string): void {
    for (const state of [this.looked, this.restedAt] as Map<string, unknown>[]) if (state.has(from)) { state.set(to, state.get(from)); state.delete(from); }
  }
}

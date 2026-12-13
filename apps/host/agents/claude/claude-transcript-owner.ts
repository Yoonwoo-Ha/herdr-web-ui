import { ConversationUnavailable } from "../common/conversation-shared.ts";
import { SESSION_ID } from "./claude-sessions.ts";

/** Inspect only complete records in the same bounded read that proves the file's identity. */
export function transcriptContinuation(text: string, session: string): string | null {
  let next: string | null = null;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let entry: unknown;
    try { entry = JSON.parse(line); } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    if (!entry || typeof entry !== "object" || !("type" in entry)) continue;
    if (entry.type !== "user" && entry.type !== "assistant" && entry.type !== "continued-in") continue;
    if ("sessionId" in entry && typeof entry.sessionId === "string" && SESSION_ID.test(entry.sessionId) && entry.sessionId !== session) {
      throw new ConversationUnavailable("no_session_id");
    }
    if (entry.type !== "continued-in") next = null;
    else if ("continuedInSessionId" in entry && typeof entry.continuedInSessionId === "string" && SESSION_ID.test(entry.continuedInSessionId)) {
      next = entry.continuedInSessionId;
    }
  }
  return next;
}

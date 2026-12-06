/**
 * A pane's `agent_session.source` when the session is only the one last seen on its screen (herdr-core, an OpenCode
 * session without a title): Chat reads it and, between turns, says so; a card answers the one request it shows, by its
 * id; no command is sent to it, as the terminal may show another session by now (#5423). Kept apart from protocol.ts so the browser can import the value (that module reads
 * the environment at load).
 */
export const OPENCODE_LAST_SEEN_SOURCE = "ovis:opencode-last-seen";

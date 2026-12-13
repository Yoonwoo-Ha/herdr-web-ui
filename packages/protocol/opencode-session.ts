/**
 * A plain or shared OpenCode title cannot prove which session is on screen. Chat labels the last session the
 * pane reported. Commands cannot target it. Cards still answer a specific request by ID (#5423, #3963).
 * Kept apart from protocol.ts so the browser can import the value (that module reads the environment at load).
 */
export const OPENCODE_LAST_SEEN_SOURCE = "ovis:opencode-last-seen";

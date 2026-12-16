/**
 * Shared Tailwind v4 utility class strings for ChatView, ChatTurn, ChatWork, ChatFallback,
 * SentWaiting, TurnTime, and Markdown.
 *
 * Every spacing and typography token references the CSS custom properties remapped by
 * `.chat-transcript` (`--space-*`, `--fs-*`, `--chat-fs-*`, `--chip-h`, `--control-h`) so chat
 * text scaling (`--chat-scale`) stays intact.
 */

export const CHAT_TURN_CLS = "chat-turn group/turn w-full [contain:layout_style]";

export const CHAT_TURN_USER_CLS =
  `${CHAT_TURN_CLS} chat-turn-user flex flex-col items-end gap-[var(--space-1)] [.chat-turn-agent+&]:mt-[var(--space-5)]`;

export const CHAT_USER_ROW_CLS =
  "chat-user-row self-stretch flex flex-col items-end gap-[var(--space-1)] [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))_and_(min-width:481px)]:flex-row-reverse [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))_and_(min-width:481px)]:justify-start [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))_and_(min-width:481px)]:gap-[var(--space-2)]";

export const CHAT_BUBBLE_BASE_CLS =
  "chat-bubble max-w-[80%] [@media(max-width:480px)]:max-w-[92%] px-[var(--space-4)] py-[var(--space-3)] border-[length:var(--hairline)] border-solid border-[color-mix(in_srgb,var(--border-strong)_70%,transparent)] rounded-tl-xl rounded-tr-xl rounded-br-sm rounded-bl-xl bg-[color-mix(in_srgb,var(--bg-elevated)_90%,var(--accent))] bg-clip-padding [box-shadow:var(--surface-highlight),var(--shadow-thumb)] text-[length:var(--chat-fs-body)] leading-[var(--lh-prose)] wrap-anywhere [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))_and_(min-width:481px)]:min-w-0";

export const CHAT_BUBBLE_CLS = `${CHAT_BUBBLE_BASE_CLS} text-text-strong`;

export const CHAT_BUBBLE_WAITING_CLS = `${CHAT_BUBBLE_BASE_CLS} text-text-dim whitespace-pre-wrap`;

export const CHAT_BUBBLE_BODY_CAPPED_CLS =
  "max-h-[calc(var(--chat-fold-lines)*var(--chat-fs-body)*var(--lh-prose))] overflow-hidden";

export const CHAT_BUBBLE_BODY_FOLDED_CLS =
  "[mask-image:linear-gradient(currentColor_calc(100%-var(--chat-fs-body)*var(--lh-prose)),transparent)]";

const CHAT_TURN_META_SHARED_CLS =
  "chat-turn-meta min-h-[var(--chip-h)] flex items-center text-text-dim text-meta transition-opacity duration-[var(--dur-fast)] ease-out motion-reduce:transition-none";

const CHAT_TURN_META_REVEAL_CLS =
  "opacity-0 pointer-events-none group-focus-within/turn:opacity-100 group-focus-within/turn:pointer-events-auto group-hover/turn:opacity-100 group-hover/turn:pointer-events-auto [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:pointer-events-auto [@media(pointer:fine)_and_(any-pointer:coarse)]:opacity-100 [@media(pointer:fine)_and_(any-pointer:coarse)]:pointer-events-auto";

export const CHAT_TURN_META_BASE_CLS =
  `${CHAT_TURN_META_SHARED_CLS} ${CHAT_TURN_META_REVEAL_CLS} gap-[var(--space-1)]`;

export const CHAT_AGENT_META_BASE_CLS =
  `${CHAT_TURN_META_SHARED_CLS} ${CHAT_TURN_META_REVEAL_CLS} chat-agent-meta gap-[var(--space-2)] [@media(pointer:coarse)]:gap-0 [&_time]:ml-[var(--space-1)]`;

export const CHAT_TURN_META_WAITING_CLS =
  `${CHAT_TURN_META_SHARED_CLS} gap-[var(--space-1)] opacity-100 pointer-events-none group-focus-within/turn:pointer-events-auto group-hover/turn:pointer-events-auto [@media(pointer:coarse)]:pointer-events-auto [@media(pointer:fine)_and_(any-pointer:coarse)]:pointer-events-auto [@media(pointer:coarse)]:flex-none`;

/** On coarse pointers, hide a turn's meta visually until the turn is tapped (`data-meta-open`) or focused. */
export const CHAT_TURN_META_TOUCH_HIDDEN_CLS =
  "[@media(pointer:coarse)]:[&:not(:focus-within)]:absolute [@media(pointer:coarse)]:[&:not(:focus-within)]:w-px [@media(pointer:coarse)]:[&:not(:focus-within)]:h-px [@media(pointer:coarse)]:[&:not(:focus-within)]:min-h-0 [@media(pointer:coarse)]:[&:not(:focus-within)]:overflow-hidden [@media(pointer:coarse)]:[&:not(:focus-within)]:[clip-path:inset(50%)] [@media(pointer:coarse)]:[&:not(:focus-within)]:whitespace-nowrap";

export const CHAT_USER_ROW_META_CLS =
  "[@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))_and_(min-width:481px)]:flex-none [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))_and_(min-width:481px)]:[&_time]:whitespace-nowrap [@media(pointer:coarse)]:h-[var(--chip-h)]";

export const CHAT_COPY_ERROR_CLS = "chat-copy-error m-0 text-danger-text text-xs";

export const CHAT_COPY_BTN_CLS =
  "icon-button chat-copy w-[var(--chip-h)] h-[var(--chip-h)] min-w-[var(--chip-h)] [&_svg]:w-[var(--fs-sm)] [&_svg]:h-[var(--fs-sm)] [@media(pointer:fine)]:relative [@media(pointer:fine)]:before:content-[''] [@media(pointer:fine)]:before:absolute [@media(pointer:fine)]:before:inset-[calc((var(--chip-h)-var(--pointer-target))/2-var(--hairline))] [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:touch-manipulation";

export const CHAT_META_BTN_CLS =
  "chat-meta-btn inline-flex items-center gap-[var(--space-1)] h-[var(--chip-h)] px-[var(--space-1)] border-0 rounded-sm bg-transparent text-text-dim text-2xs font-semibold tracking-[var(--tracking-caps)] cursor-pointer hover:bg-hover hover:text-text-strong [&_svg]:w-[var(--fs-sm)] [&_svg]:h-[var(--fs-sm)] [@media(pointer:fine)]:h-[var(--pointer-target)] [@media(pointer:fine)]:my-[calc((var(--chip-h)-var(--pointer-target))/2)] [@media(pointer:coarse)]:touch-manipulation";

export const CHAT_AGENT_META_BTN_CLS =
  `${CHAT_META_BTN_CLS} [@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] [@media(pointer:coarse)]:px-[var(--space-2)] [@media(pointer:coarse)]:my-[calc((var(--chip-h)-var(--touch-target))/2)] [@media(pointer:coarse)]:first:pl-0`;

export const CHAT_OUTCOME_ACTION_CLS =
  "chat-outcome-action min-h-[var(--chip-h)] px-[var(--space-1)] border-0 rounded-sm bg-transparent text-text-strong text-xs cursor-pointer hover:bg-hover [@media(pointer:coarse)]:min-h-[var(--touch-target)]";

const CHAT_TOOL_IO_CORE_CLS =
  "chat-tool-io w-full m-0 px-[var(--space-3)] font-mono text-xs leading-[var(--lh-base)] whitespace-pre-wrap wrap-anywhere [&_pre]:m-0 [&_pre]:whitespace-pre-wrap [&_pre]:wrap-anywhere [&_p]:m-0 [&_p]:whitespace-pre-wrap [&_p]:wrap-anywhere [&>:not(:first-child):not(.markdown-file)]:mt-[var(--space-2)]";

/** Mutually exclusive layout/surface/tone classes for `.chat-tool-io` so Tailwind utility order never collides. */
export function chatToolIoCls(opts?: { unbounded?: boolean; integrated?: boolean; error?: boolean }): string {
  const heightOverflow = opts?.unbounded ? "max-h-none overflow-visible" : "max-h-[calc(var(--row-h)*5)] overflow-auto";
  const frame = opts?.integrated
    ? "pt-[var(--space-1)] pb-[var(--space-2)] border-0 rounded-none bg-transparent"
    : "py-[var(--space-2)] border-[length:var(--hairline)] border-solid border-border rounded-md bg-panel";
  const tone = opts?.error ? "text-status-blocked" : "text-text";
  return `${CHAT_TOOL_IO_CORE_CLS} ${heightOverflow} ${frame} ${tone}`;
}

export const CHAT_TOOL_IO_CLS = chatToolIoCls();
export const CHAT_SHELL_STDERR_CLS = `${chatToolIoCls({ error: true })} chat-shell-stderr`;

export const CHAT_CMD_COPY_CLS =
  "icon-button chat-cmd-copy flex-none w-[var(--pointer-target)] h-[var(--pointer-target)] rounded-sm text-text-dim [&_svg]:w-[var(--fs-sm)] [&_svg]:h-[var(--fs-sm)] [&.is-copied]:text-status-done";

export const CHAT_TASK_RESULT_COPY_CLS =
  `${CHAT_CMD_COPY_CLS} chat-task-result-copy [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:touch-manipulation`;

export const CHAT_CMD_PROMPT_CLS =
  "chat-cmd-prompt flex-none text-accent font-mono text-xs font-semibold leading-[var(--lh-base)] select-none";

export const CHAT_CMD_LINE_CLS =
  "chat-cmd-line flex-1 min-w-0 m-0 text-text-strong font-mono text-xs leading-[var(--lh-base)] whitespace-pre-wrap wrap-anywhere";

export const WORK_ROW_DIFFSTAT_CLS =
  "work-row-diffstat flex-none inline-flex items-center gap-[var(--space-1)] px-[var(--space-1-5)] rounded-pill bg-[color-mix(in_srgb,var(--bg-elevated)_65%,transparent)] shadow-[inset_0_0_0_var(--hairline)_var(--border-hairline)] font-mono text-2xs font-medium [font-variant-numeric:var(--font-numeric)] whitespace-nowrap";

export const CHAT_CODE_MORE_CLS =
  "markdown-code-more w-full min-h-[var(--control-h)] px-[var(--space-3)] border-0 border-t-[length:var(--hairline)] border-t-border bg-transparent text-text-dim font-mono text-meta text-left cursor-pointer select-none hover:bg-hover hover:text-text [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:touch-manipulation";

const CHAT_COMPACT_BASE_CLS = "chat-compact text-text-dim text-sm group/compact";

export const CHAT_COMPACT_CLS =
  `${CHAT_COMPACT_BASE_CLS} my-[calc(var(--space-4)-(var(--pointer-target)-var(--chip-h))/2)] [@media(pointer:coarse)]:my-[calc(var(--space-4)-(var(--touch-target)-var(--chip-h))/2)]`;

export const CHAT_ABANDONED_CLS = `${CHAT_COMPACT_BASE_CLS} chat-abandoned my-[var(--space-2)]`;

export const CHAT_COMPACT_SUMMARY_CLS =
  "flex items-center gap-[var(--space-2)] min-h-[var(--pointer-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:touch-manipulation cursor-pointer list-none [&::-webkit-details-marker]:hidden before:content-[''] before:flex-1 before:border-t-[length:var(--hairline)] before:border-t-border after:content-[''] after:flex-1 after:border-t-[length:var(--hairline)] after:border-t-border [&_.chat-time]:flex-none";

export const CHAT_COMPACT_TEXT_CLS =
  "chat-compact-text mt-[var(--space-2)] p-[var(--space-3)] border-[length:var(--hairline)] border-solid border-border rounded-lg";

export const CHAT_FRESH_FADE_CLS =
  "data-[fresh=true]:transition-opacity data-[fresh=true]:duration-[var(--dur-base)] data-[fresh=true]:ease-out data-[fresh=true]:starting:opacity-0 data-[fresh=true]:motion-reduce:transition-none";

const WORK_HEAD_COMMON_CLS =
  "group/head flex items-center gap-[var(--space-2)] w-full min-h-[var(--control-h)] [@media(pointer:fine)]:min-h-[28px] [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:touch-manipulation px-[var(--space-1)] border-0 rounded-md bg-transparent text-text-dim text-left transition-[background-color,color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none";

export const WORK_BLOCK_HEAD_CLS =
  `work-block-head ${WORK_HEAD_COMMON_CLS} text-sm cursor-pointer hover:[--work-shimmer-surface:var(--bg-hover)] hover:bg-hover hover:text-text`;

export const WORK_PENDING_HEAD_CLS =
  `work-block-head ${WORK_HEAD_COMMON_CLS} text-sm cursor-default [--work-shimmer-surface:var(--surface-card)]`;

export const WORK_ROW_HEAD_CLS =
  `work-row-head ${WORK_HEAD_COMMON_CLS} font-mono text-xs cursor-pointer hover:[--work-shimmer-surface:var(--bg-hover)] hover:bg-hover hover:text-text aria-expanded:bg-[color-mix(in_srgb,var(--bg-elevated)_55%,transparent)] aria-expanded:shadow-[var(--surface-highlight)] aria-expanded:text-text`;

const WORK_CARET_COMMON_CLS =
  "work-row-caret flex-none inline-flex items-center justify-center w-[var(--fs-sm)] h-[var(--fs-sm)] text-text-dim transition-opacity duration-[var(--dur-fast)] ease-out motion-reduce:transition-none group-aria-expanded/head:opacity-85 group-hover/head:opacity-90 [&_svg]:w-full [&_svg]:h-full";

export const WORK_BLOCK_CARET_CLS = `${WORK_CARET_COMMON_CLS} opacity-50`;
export const WORK_ROW_CARET_CLS = `${WORK_CARET_COMMON_CLS} ml-auto opacity-35`;

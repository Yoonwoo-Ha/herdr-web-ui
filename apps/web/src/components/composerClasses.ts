/**
 * Shared Tailwind v4 utility class constants for the core Composer surface.
 *
 * Keeps `Composer.tsx` and its sibling modules under the file-length ceiling and ensures
 * mutually exclusive state variants (border, color, padding, opacity) never collide in
 * Tailwind v4's utility emission order (no Preflight).
 */

export const COMPOSER_SURFACE_BASE_CLS =
  "composer-surface group/surface relative z-[1] w-[min(100%,var(--chat-w))] mx-auto grid grid-cols-[auto_minmax(0,1fr)_auto] bg-clip-padding transition-[border-color,box-shadow] duration-[var(--dur-fast)] ease-[var(--ease-out)] motion-reduce:transition-none";

export const COMPOSER_SURFACE_IDLE_CLS =
  "[border:var(--hairline)_solid_var(--border-strong)] [box-shadow:var(--shadow-card),var(--surface-highlight)] focus-within:border-[color-mix(in_srgb,var(--accent)_72%,var(--border-strong))] focus-within:[box-shadow:var(--shadow-card),var(--surface-highlight),0_0_0_3px_color-mix(in_srgb,var(--accent)_14%,transparent)]";

export const COMPOSER_SURFACE_DRAGGING_CLS =
  "is-dragging [border:var(--hairline)_solid_var(--accent)] [box-shadow:0_0_0_var(--hairline)_var(--accent)]";

const COMPOSER_FIELD_SHARED_CLS =
  "[grid-area:text] w-full min-w-0 max-h-[10lh] pt-[var(--space-4)] pr-[var(--space-4)] pb-[var(--space-1)] pl-[var(--space-4)] [@media(max-width:480px)]:pt-[var(--space-3)] [@media(max-width:480px)]:pr-[var(--space-3)] [@media(max-width:480px)]:pb-0 [@media(max-width:480px)]:pl-[var(--space-3)] resize-none overflow-x-hidden overflow-y-auto [overflow-wrap:anywhere] [scrollbar-gutter:stable] [scrollbar-width:thin] [scrollbar-color:var(--border-strong)_transparent] bg-transparent border-0 outline-0 text-text-strong caret-[var(--caret-color)] [font-family:var(--font-chat,var(--font-ui))] text-[length:max(var(--fs-input),calc(var(--fs-chat)*var(--chat-scale,1)))] leading-[var(--lh-base)] [@media(hover:hover)_and_(pointer:fine)]:text-[length:max(11px,calc(var(--fs-chat)*var(--chat-scale,1)))] [@media(hover:hover)_and_(pointer:fine)]:leading-[var(--lh-code)]";

export const COMPOSER_TEXT_CLS =
  `composer-text ${COMPOSER_FIELD_SHARED_CLS} min-h-[calc(1lh+var(--space-5))] [@media(pointer:coarse)]:max-h-[min(10lh,max(2lh,calc(var(--app-height,100dvh)*0.3)))] focus-visible:outline-0 placeholder:text-text-dim disabled:opacity-70 disabled:cursor-not-allowed`;

export const COMPOSER_MEASURE_CLS =
  `composer-measure ${COMPOSER_FIELD_SHARED_CLS} absolute inset-0 h-0 min-h-0 invisible pointer-events-none`;

export const COMPOSER_CONTROLS_LEFT_CLS =
  "composer-controls composer-controls-left [grid-area:left] flex items-center gap-[var(--space-2)] min-h-[var(--control-h)] pt-[var(--space-2)] pr-0 pb-[var(--space-2)] pl-[var(--space-3)] [@media(max-width:480px)]:pt-[var(--space-1)] [@media(max-width:480px)]:pb-[var(--space-2)] [@media(max-width:480px)]:pl-[var(--space-1)]";

export const COMPOSER_CONTROLS_RIGHT_CLS =
  "composer-controls composer-controls-right [grid-area:right] flex items-center gap-[var(--space-2)] min-h-[var(--control-h)] pt-[var(--space-2)] pr-[var(--space-3)] pb-[var(--space-2)] pl-0 [@media(max-width:480px)]:pt-[var(--space-1)] [@media(max-width:480px)]:pr-[var(--space-1)] [@media(max-width:480px)]:pb-[var(--space-2)]";

export const COMPOSER_ICON_BTN_CLS =
  "icon-button inline-flex items-center justify-center flex-none w-[var(--control-h)] h-[var(--control-h)] p-0 bg-transparent [border:var(--hairline)_solid_transparent] rounded-pill text-text-dim cursor-pointer touch-manipulation transition-[background-color,border-color] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:enabled:bg-hover active:bg-elevated active:border-accent active:text-text-strong disabled:opacity-70 disabled:cursor-default focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] [@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[calc(var(--touch-target)+var(--space-1))] [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)]";

export const COMPOSER_ACTION_BASE_CLS =
  "composer-action relative inline-flex items-center justify-center flex-none w-[var(--space-8)] h-[var(--space-8)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] p-0 border-0 rounded-pill bg-transparent cursor-pointer touch-manipulation transition-transform duration-[var(--dur-fast)] ease-out motion-reduce:transition-none motion-safe:hover-fine:active:enabled:scale-[0.94] disabled:cursor-default focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] [&_svg]:relative [&_svg]:w-[var(--space-4)] [&_svg]:h-[var(--space-4)]";

export const COMPOSER_SEND_IDLE_CLS =
  `${COMPOSER_ACTION_BASE_CLS} composer-send text-primary-text [--composer-action-fill:var(--primary)] hover:enabled:[--composer-action-fill:var(--primary-hover)] disabled:opacity-70`;

export const COMPOSER_SEND_BUSY_CLS =
  `${COMPOSER_ACTION_BASE_CLS} composer-send text-primary-text [--composer-action-fill:var(--primary)] opacity-100`;

export const COMPOSER_STOP_CLS =
  `${COMPOSER_ACTION_BASE_CLS} composer-stop [--composer-action-fill:var(--text-strong)] text-bg hover:enabled:[--composer-action-fill:var(--status-blocked)] focus-visible:enabled:[--composer-action-fill:var(--status-blocked)] disabled:[--composer-action-fill:transparent] disabled:text-text-dim disabled:opacity-70`;

export const COMPOSER_QUICK_CLS =
  "composer-quick w-[min(100%,var(--chat-w))] mx-auto flex gap-[var(--space-2)] mb-[var(--space-2)] overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

const COMPOSER_QUICK_REPLY_BASE_CLS =
  "composer-quick-reply flex-none min-h-[var(--control-h)] [@media(pointer:coarse)]:min-h-[calc(var(--touch-target)+var(--space-1))] px-[var(--space-3)] overflow-hidden rounded-pill bg-elevated bg-clip-padding shadow-[var(--surface-highlight)] text-sm text-ellipsis whitespace-nowrap cursor-pointer touch-manipulation transition-[background-color,border-color,color,box-shadow] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none hover:enabled:bg-hover hover:enabled:border-accent disabled:opacity-50 disabled:cursor-default";

export const COMPOSER_QUICK_REPLY_CLS =
  `${COMPOSER_QUICK_REPLY_BASE_CLS} max-w-[16em] [border:var(--hairline)_solid_var(--border)] text-text`;

export const COMPOSER_SUGGESTION_CLS =
  `${COMPOSER_QUICK_REPLY_BASE_CLS} composer-suggestion max-w-full [border:var(--hairline)_dashed_var(--border)] text-text-dim`;

export const COMPOSER_STATUS_CLS =
  "composer-status group/status [grid-area:status] flex flex-nowrap items-center justify-end gap-[var(--space-1)] min-w-0 min-h-[var(--chip-h)] pt-[var(--space-2)] pr-[var(--space-2)] pb-[var(--space-2)] pl-[var(--space-2)] [@media(max-width:480px)]:pt-[var(--space-1)] [@media(max-width:480px)]:pr-[var(--space-2)] [@media(max-width:480px)]:pb-[var(--space-2)] [@media(max-width:480px)]:pl-[var(--space-1)] text-text-dim text-xs whitespace-nowrap overflow-hidden data-[offline]:justify-start data-[hint]:flex-wrap data-[hint]:gap-y-0 group-data-[compact]/surface:data-[hint]:justify-start group-data-[compact]/surface:data-[hint]:pt-[var(--space-1)] group-data-[compact]/surface:data-[hint]:pr-[var(--space-4)] group-data-[compact]/surface:data-[hint]:pb-0 group-data-[compact]/surface:data-[hint]:pl-[var(--space-4)] [@media(max-width:480px)]:group-data-[compact]/surface:data-[hint]:pr-[var(--space-3)] [@media(max-width:480px)]:group-data-[compact]/surface:data-[hint]:pl-[var(--space-3)] has-[.composer-context:focus-visible]:overflow-visible has-[.composer-model-switch:focus-visible]:overflow-visible";

export const COMPOSER_STATUS_META_CLS =
  "composer-status-meta contents group-data-[hint]/status:flex group-data-[hint]/status:flex-[0_1_auto] group-data-[hint]/status:items-center group-data-[hint]/status:justify-end group-data-[hint]/status:gap-[var(--space-1)] group-data-[hint]/status:min-w-0 group-data-[hint]/status:overflow-hidden [.composer-status[data-hint][data-meta-empty]>&]:contents has-[.composer-context:focus-visible]:overflow-visible has-[.composer-model-switch:focus-visible]:overflow-visible";

export const COMPOSER_PILL_CLS =
  "composer-pill flex flex-[0_1_auto] items-center gap-[var(--space-2)] min-w-0 h-[var(--control-h)] px-[var(--space-3)] rounded-pill bg-[color-mix(in_srgb,var(--bg-hover)_58%,transparent)] contrast-more:shadow-[inset_0_0_0_var(--hairline)_var(--border-contrast)] overflow-hidden transition-[box-shadow,background-color] duration-[var(--dur-fast)] ease-[var(--ease-out)] group-data-[hint-alone]/status:h-[var(--chip-h)] [.composer-status:is([data-model='tight'],[data-model='wrap'])_&]:gap-[var(--space-1)] [.composer-status:is([data-model='tight'],[data-model='wrap'])_&]:px-[var(--space-2)] group-data-[model=wrap]/status:h-auto group-data-[model=wrap]/status:min-h-[var(--control-h)] [.composer-status[data-model='wrap'][data-hint-alone]_&]:h-auto [.composer-status[data-model='wrap'][data-hint-alone]_&]:min-h-[var(--chip-h)] [@media(pointer:coarse)]:has-[.composer-model-switch]:[overflow:clip_visible] has-[.composer-context:focus-visible]:overflow-visible has-[.composer-model-switch:focus-visible]:overflow-visible";

export const COMPOSER_PILL_BARE_CLS = "composer-pill is-bare contents";

const COMPOSER_MODEL_BASE_CLS =
  "composer-model flex-[0_1_auto] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap group-data-[model=wrap]/status:whitespace-normal group-data-[model=wrap]/status:[overflow-wrap:anywhere] [@media(hover:hover)]:[.composer-model-switch:hover_&]:text-text-strong [.composer-model-switch:active:not([aria-disabled='true'])_&]:text-text-strong";

export const COMPOSER_MODEL_NAMED_CLS = `${COMPOSER_MODEL_BASE_CLS} text-text font-medium`;
export const COMPOSER_MODEL_ID_CLS = `${COMPOSER_MODEL_BASE_CLS} is-id text-text font-mono font-normal`;
export const COMPOSER_MODEL_NONE_CLS = `${COMPOSER_MODEL_BASE_CLS} is-none text-inherit font-normal`;

import { menuItemClasses, menuSurfaceClasses } from "./ui/menuClasses.ts";

export const COMPOSER_REASONING_CLS =
  "composer-reasoning flex-[0_100_auto] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap group-data-[model]/status:absolute group-data-[model]/status:w-px group-data-[model]/status:h-px group-data-[model]/status:-m-px group-data-[model]/status:p-0 group-data-[model]/status:overflow-hidden group-data-[model]/status:[clip:rect(0_0_0_0)] group-data-[model]/status:text-clip group-data-[model]/status:whitespace-nowrap group-data-[model]/status:border-0";

export const COMPOSER_MENU_CLS = menuSurfaceClasses(
  "composer-menu absolute right-0 bottom-[calc(100%+var(--space-2))] left-0 z-[var(--z-popover)] max-h-[calc(var(--row-h)*5)] [@media(min-width:769px)_and_(hover:hover)_and_(pointer:fine)]:[.terminal-stack.is-greeted_&]:max-h-[min(calc(var(--row-h)*5),calc(var(--composer-room,100dvh)-var(--space-2)*2))] [&>.composer-menu-list>.composer-menu-group:first-child>:first-child]:pe-[calc(var(--control-h)+var(--space-1))] [&>.composer-menu-close+.composer-menu-group>:first-child]:pe-[calc(var(--control-h)+var(--space-1))] [@media(pointer:coarse)]:[&>.composer-menu-list>.composer-menu-group:first-child>:first-child]:pe-[calc(var(--touch-target)+var(--space-1))] [@media(pointer:coarse)]:[&>.composer-menu-close+.composer-menu-group>:first-child]:pe-[calc(var(--touch-target)+var(--space-1))] [@media(pointer:coarse)]:[&>.composer-menu-list>.composer-menu-group:first-child>.menu-heading:first-child]:flex [@media(pointer:coarse)]:[&>.composer-menu-list>.composer-menu-group:first-child>.menu-heading:first-child]:items-center [@media(pointer:coarse)]:[&>.composer-menu-list>.composer-menu-group:first-child>.menu-heading:first-child]:min-h-[var(--touch-target)]",
  { overflow: "y-auto" },
);

export const COMPOSER_MENU_CLOSE_CLS =
  "composer-menu-close sticky top-0 z-[1] flex-none self-end inline-grid place-items-center w-[var(--control-h)] h-[var(--pointer-target)] mb-[calc(-1*var(--pointer-target))] p-0 border-0 rounded-md bg-panel text-text-dim cursor-pointer hover:bg-hover hover:text-text focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(-1*var(--ring-offset))] [&_svg]:w-[var(--fs-md)] [&_svg]:h-[var(--fs-md)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)] [@media(pointer:coarse)]:mb-[calc(-1*var(--touch-target))]";

/** A name's own weight hides the chosen row's, so forced colours, which drop its fill, draw an outline. A row under the close button ends before it. */
export const COMPOSER_MENU_ITEM_CLS = menuItemClasses(
  "shrink-0 w-full text-start forced-colors:aria-selected:[outline:calc(2*var(--hairline))_solid_Highlight] forced-colors:aria-selected:outline-offset-[calc(-2*var(--hairline))] data-[under-close]:pe-[calc(var(--control-h)+var(--space-1))] [@media(pointer:coarse)]:data-[under-close]:pe-[calc(var(--touch-target)+var(--space-1))] data-[origin=user]:[&_svg]:text-accent [@media(max-width:480px)]:flex-wrap [@media(max-width:480px)]:items-start [@media(max-width:480px)]:gap-y-0 [@media(max-width:480px)]:text-lg [@media(max-width:480px)]:[&>svg]:self-center",
);

/** A name keeps one weight, so the choice moving over it moves nothing; short names share a width, so what follows lines up. A long name gives way to
 *  the description and the source; on a phone it starts from no width, so it never pushes the source to a line of its own. */
export const COMPOSER_MENU_MAIN_CLS =
  "menu-item-main flex-[0_1_auto] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-medium text-text-strong [@media(max-width:480px)]:flex-[1_1_0]";

export const COMPOSER_MENU_NAMED_CLS =
  "[@media(min-width:481px)]:min-w-[min(12em,38%)] [@media(min-width:481px)]:[svg~&]:min-w-[calc(min(12em,38%)-var(--icon-size-md)-var(--space-2))]";

export const COMPOSER_MENU_HINT_CLS =
  "menu-item-hint flex-[1_1_0] min-w-0 [@media(min-width:481px)]:min-w-[min(8em,30%)] truncate font-normal text-xs [font-variant-numeric:var(--font-numeric)] text-text-dim [@media(max-width:480px)]:order-1 [@media(max-width:480px)]:flex-[1_1_100%] [@media(max-width:480px)]:text-md [@media(max-width:480px)]:leading-[1.35]";

export const COMPOSER_MENU_SOURCE_CLS =
  "composer-menu-source flex-none ms-auto font-normal text-xs text-text-dim [@media(max-width:480px)]:self-center [@media(max-width:480px)]:text-md";

export const COMPOSER_MENU_HEADING_CLS =
  "menu-heading px-[var(--space-2)] pt-[var(--space-2)] pb-[var(--space-1)] text-meta font-medium leading-[1.35] text-text-dim";

/** What the menu says in place of rows: it starts under the heading and ends before the close button, which stays over it. */
export const COMPOSER_MENU_NOTE_CLS =
  "chat-inline-state self-start ps-[var(--space-2)] pb-[var(--space-1)] pe-[calc(var(--control-h)+var(--space-1))] [@media(pointer:coarse)]:pe-[calc(var(--touch-target)+var(--space-1))]";

export const COMPOSER_NOTE_BASE_CLS =
  "composer-note w-[min(100%,var(--chat-w))] mx-auto flex flex-wrap items-center gap-y-[var(--space-1)] gap-x-[var(--space-2)] mb-[var(--space-2)] pt-[var(--space-2)] pr-[var(--space-2)] pb-[var(--space-2)] pl-[var(--space-3)] rounded-lg text-text text-sm leading-[var(--lh-base)]";

export const COMPOSER_NOTE_ACTION_CLS =
  "btn composer-note-action h-[var(--bar-control-h)] min-h-[var(--bar-control-h)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] px-[var(--space-2-5)] text-meta";

export const COMPOSER_GREETING_BASE_CLS =
  "composer-greeting absolute bottom-full inset-x-[var(--space-4)] max-w-[var(--content-w)] mx-auto pb-[var(--space-4)] text-center [text-wrap:balance] [overflow-wrap:anywhere] [@media(pointer:coarse)]:pointer-events-none [.composer[data-dictating]_&]:invisible";

/** What stands open over the page, or was opened there. */
const OPEN = "[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [aria-haspopup][aria-expanded=true]", FIELD = "input, textarea, [contenteditable]";

/**
 * Whether a terminal takes the keyboard as it comes, from what `has` it by then: from nobody, and from what led to its pane. That is what had it as the pane was asked for
 * (`asker`), or as the part that draws a terminal came (`before`), but no field: that one may have been entered since. Who opened a menu or a window meanwhile keeps it, and so
 * does who has begun to write elsewhere, as an address in a box beside it: the rest of that would run here as a command.
 */
export const takesFrom = (has: Element | null, asker: Element | null, before: Element | null): boolean =>
  has === null || has === document.body || (!has.closest(OPEN) && (has === asker || (has === before && !has.matches(FIELD))));

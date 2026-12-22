export const TAB_MIN_WIDTH = 120;
export const TAB_MORE_WIDTH = 56;
/** `--tab-pinned-w`: a pinned tab draws its icon and status alone */
export const TAB_PINNED_WIDTH = 44;

/**
 * The tabs the header's row has room for, by index: all of them, else the open tab, the one being renamed (`keep`) and
 * the first others that fit beside the More button. The `pinned` tabs before `lead` are narrow; one being renamed is not.
 */
export function tabsInRow(count: number, open: number, room: number, add: number, openWidth = TAB_MIN_WIDTH, keep = -1, gap = 0, pinned = 0, lead = pinned): number[] {
  const all = Array.from({ length: count }, (_, index) => index);
  const width = (index: number): number => index === open ? openWidth : index < lead && index >= lead - pinned && index !== keep ? TAB_PINNED_WIDTH : TAB_MIN_WIDTH;
  if (all.reduce((sum, index) => sum + width(index) + gap, add) <= room) return all;
  const shown = new Set(keep >= 0 && keep < count ? [open, keep] : [open]);
  let left = room - add - TAB_MORE_WIDTH - gap;
  for (const index of shown) left -= width(index) + gap;
  for (const index of all) {
    if (shown.has(index)) continue;
    const need = width(index) + gap;
    if (need > left) break;
    left -= need;
    shown.add(index);
  }
  return all.filter((index) => shown.has(index));
}

/**
 * A mouse wheel turns vertically: over a row whose content does not fit, it moves the row sideways. Anything with
 * sideways motion (a trackpad, even a mostly vertical diagonal swipe) is the browser's: moved by deltaY alone, the
 * row would go against the swipe's sideways part (#2103). React's own onWheel is passive, so the listener is the
 * row's own; what is returned takes it off again.
 */
export function wheelSideways(row: HTMLElement): () => void {
  const onWheel = (event: WheelEvent): void => {
    if (event.ctrlKey || event.deltaX !== 0 || event.deltaY === 0 || row.scrollWidth <= row.clientWidth) return;
    event.preventDefault();
    // deltaY is in pixels, lines (Firefox's mouse wheel) or pages, as deltaMode says
    const step = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? Number.parseFloat(getComputedStyle(row).fontSize) * 1.5 || 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? row.clientWidth : 1;
    row.scrollLeft += event.deltaY * step;
  };
  row.addEventListener("wheel", onWheel, { passive: false });
  return () => row.removeEventListener("wheel", onWheel);
}

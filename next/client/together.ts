/**
 * Says of each time that something comes whether it may be told now: `most` times in one breath, and what comes behind them
 * is told `later`, all of it together. Each telling is a drawing, and while another one waits React takes more than fifty of
 * them in a row for one without end, and draws nothing any more.
 */
export function inBreaths(most: number, later: () => void): () => boolean {
  let times = 0;
  return () => {
    if (times === 0) setTimeout(() => { const held = times > most; times = 0; if (held) later(); });
    times += 1;
    return times <= most;
  };
}

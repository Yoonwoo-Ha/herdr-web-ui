/** What stands behind a pane until it is wanted. `away`: nobody sees any of it. */
export interface Resting<T> { readonly away: boolean; readonly shown: T }

/** Its way out has ended. That may be told late, when it comes again already. */
export const restingOnceGone = <T>(was: Resting<T>, comes: boolean): Resting<T> => ({ ...was, away: !comes });

/** What it shows at a drawing. Away, that is what it showed as it went, however much is told since: all of it would be drawn time and again for nobody. As it `comes`, and while somebody `uses` it all the same, it is what it is by `now`. */
export function restingAt<T>(was: Resting<T>, { comes, uses, now }: { comes: boolean; uses: boolean; now: T }): Resting<T> {
  const away = was.away && !comes;
  return { away, shown: away && !uses ? was.shown : now };
}

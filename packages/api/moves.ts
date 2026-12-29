/**
 * The moves that bring what stands in `order` into `wanted`, and no more of them than are needed: between two of them
 * others see it half done. What `wanted` does not name comes after what it does. As herdr counts, `at` is the place
 * between the others while the one that moves still stands in its own.
 */
export function movesTo(order: readonly string[], wanted: readonly string[]): { id: string; at: number }[] {
  const named = [...new Set(wanted)].filter((id) => order.includes(id)), all = [...named, ...order.filter((id) => !named.includes(id))], from = all.map((id) => order.indexOf(id));
  // the longest run of those that stand in that order already stays, `best[i]` the one that ends with `i`
  const best: number[][] = [];
  for (const [i, place] of from.entries()) best.push([...best.filter((_, j) => from[j]! < place).reduce<number[]>((most, run) => run.length > most.length ? run : most, []), i]);
  const stay = new Set(best.reduce<number[]>((most, run) => run.length > most.length ? run : most, [])), now = [...order];
  return all.flatMap((id, i) => {
    if (stay.has(i)) return [];
    const at = i === 0 ? 0 : now.indexOf(all[i - 1]!) + 1, was = now.indexOf(id);
    now.splice(was, 1);
    now.splice(at > was ? at - 1 : at, 0, id);
    return [{ id, at }];
  });
}

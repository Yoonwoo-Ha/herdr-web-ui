/** Labels for /statechart. Token 2 looks like token 1 in the composer but was retyped. */
interface State {
  readonly locked: boolean;
  readonly scenario: string;
  readonly tab: readonly { readonly pc: string; readonly k: string }[];
  readonly history: readonly { readonly db: { readonly text: Readonly<Record<"old" | "new", readonly number[]>> } }[];
  readonly lostEdit: boolean;
  readonly unrestricted: boolean;
}
export const title = "Two tabs sending a composer draft";
export function state(v: State): string {
  const show = (tokens: readonly number[]) => tokens.map(n => ["", "original", "retyped", "suffix", "other"][n]).join("+") || "empty";
  const latest = v.history.at(-1);
  const handed = v.tab.flatMap((tab, i) => tab.pc === "idle" ? [] : [`tab ${i + 1} (${tab.k})`]);
  return [
    `${v.scenario}, ${v.locked ? "with" : "without"} Web Locks`,
    `old: ${show(latest?.db.text.old ?? [])}, new: ${show(latest?.db.text.new ?? [])}`,
    `handed to send by: ${handed.join(", ") || "neither tab"}`,
    ...(v.lostEdit ? ["ack removed new typing"] : []),
    ...(v.unrestricted ? ["quoted handoff lacked its restriction"] : []),
  ].join("; ");
}

export function step(action: string): string | null {
  switch (action) {
    case "Handoff": return "Press Send: claim from one view, publish the lease and hand off the payload";
    case "Expire": return "The sender is gone and its lease ages out";
    case "Deliver": return "Handle a storage event using this task's view";
    case "EditBox": return "Append to or clear the box";
    case "Retype": return "Retype the original character as new input";
    case "Ack": return "Settle from one view: write the remaining text, then release the lease";
    case "Move": return "Read both keys and the source lease in one view; carry the draft to its new key";
    default: return null;
  }
}

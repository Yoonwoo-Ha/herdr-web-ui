/**
 * A stand-in for Claude Code in a pane of a test: it draws Claude's box and its question before a command, tells the
 * runtime its state, and keeps what it was typed and what it made of it. The test gives it orders over a socket.
 *
 *   bun scripted.fixture.ts <socket>
 */
import { ask } from "./ask.ts";
import { until } from "./live.fixture.ts";

export interface Told {
  /** Every byte that was typed. */
  typed: string;
  messages: string[];
  /** The commands somebody answered, each with the option. */
  answers: string[];
}
export interface Orders {
  /** Asks about these commands, one after the other: the next is on the screen `after` ms after an answer. */
  ask?: string[];
  after?: number;
  /** Words somebody typed in the terminal and did not send. */
  draft?: string;
  /** Shows a view of its own for the next `/` command, and with `closes` for no more than a moment. */
  views?: "stays" | "closes";
  /** And those of them behind its cursor, on the same row. */
  behind?: string;
  /** Holds what it is sent, and gives all of it back into its line when it is stopped. */
  holds?: boolean;
  /** What it does with the next Enter or paste: nothing at all. */
  deaf?: "enter" | "paste";
  /** Words that somebody types right before the next paste. */
  before?: string;
  /** Asks about these commands the moment words are pasted, or with `deaf: "enter"` in place of taking them. */
  interrupt?: string[];
  working?: boolean;
  /** Clears its terminal and shows a conversation, each line as Claude does. */
  said?: string[];
  /** Does so the moment words are pasted. */
  moves?: string[];
}

/** Gives it orders, and tells what it did so far. */
export const scripted = (socket: string) => async (orders: Orders = {}): Promise<Told> =>
  await until(async () => await (await fetch("http://agent/", { unix: socket, method: "POST", body: JSON.stringify(orders) })).json() as Told);

if (import.meta.main) {
  const told: Told = { typed: "", messages: [], answers: [] };
  let said: string[] = [], moves: string[] | undefined;
  let asks: string[] = [], interrupt: string[] = [], held: string[] | null = null, views: Orders["views"], viewing = false, after = 0, draft = "", before = "", behind = "", deaf: Orders["deaf"], working = false, open = false, openedAt = 0, cursor = 0;

  const { HERDR_SOCKET_PATH: herdr, HERDR_PANE_ID: pane_id } = process.env;
  let reported: Promise<unknown> = Promise.resolve();
  const report = (state = open ? "blocked" : working ? "working" : "idle"): void => {
    if (herdr) reported = reported.then(() => ask(herdr, "pane.report_agent", { pane_id, source: "scripted", agent: "claude", state }));
    else process.stdout.write(`\x1b]7501;state=${state}:app=claude-code\x1b\\`);
  };

  const OPTIONS = ["Yes", "Yes, and don't ask again for this command", "No"];
  const draw = (): void => {
    const rule = "─".repeat(process.stdout.columns || 80);
    const dialog = [rule, " Bash command", "", ` ${asks[0]}`, "", " Do you want to proceed?", ...OPTIONS.map((option, at) => ` ${at === cursor ? "❯" : " "} ${at + 1}. ${option}`), "", " esc to cancel · tab to amend"];
    const box = [rule, `❯ ${draft + behind || "\x1b[7mT\x1b[0m\x1b[2mry \"fix the login\"\x1b[0m"}`.replaceAll("\n", "\r\n  "), rule, "\x1b[2m  ? for shortcuts\x1b[0m"];
    process.stdout.write(`\x1b[2J\x1b[H${[...said.slice(-12), "", ...(viewing ? [rule, "  Settings", "", "  Esc to close"] : open ? dialog : box)].join("\r\n")}`);
  };
  const show = async (): Promise<void> => {
    if (after) { draw(); await Bun.sleep(after); }
    open = asks.length > 0;
    cursor = 0;
    if (open) report();
    draw();
    openedAt = Date.now();
  };
  const surprise = (): void => { if (interrupt.length) { asks = interrupt; interrupt = []; void show(); } };
  const press = (key: string): void => {
    // as Claude does, lest somebody answers by accident what has just come up
    if (open && Date.now() - openedAt < 150) return;
    if (key === "\r" && deaf === "enter") { deaf = undefined; surprise(); return; }
    if (!open) {
      if (viewing) { if (key === "\x1b") viewing = false; }
      else if (key === "\r" && views && draft.startsWith("/")) { viewing = true; draft = ""; if (views === "closes") setTimeout(() => { viewing = false; draw(); }, 200); views = undefined; }
      else if (key === "\r" && draft.endsWith("\\")) draft = `${draft.slice(0, -1)}\n`;
      else if (key === "\r" && draft) { held?.push(draft.trimEnd()); told.messages.push(draft); said.push(`❯ ${draft.replaceAll("\n", "\r\n  ")}`); draft = ""; working = true; report(); }
      else if (key === "\x1b" && working) { working = false; draft = held?.splice(0).join("\n") ?? draft; report(); }
      // the cursor stands at the end: a row, or where that is empty the break before it
      else if (key === "\x15") draft = draft.endsWith("\n") ? draft.slice(0, -1) : draft.slice(0, draft.lastIndexOf("\n") + 1);
      else if (key === "\x0b") behind = "";
      else if (key >= " " && !key.startsWith("\x1b")) draft += key;
    } else if (key === "\x1b[A") cursor = Math.max(0, cursor - 1);
    else if (key === "\x1b[B") cursor = Math.min(OPTIONS.length - 1, cursor + 1);
    else if (key === "\r") {
      told.answers.push(`${asks.shift()}: ${OPTIONS[cursor]}`);
      open = false;
      report("working");
      void show();
      return;
    }
    draw();
  };

  process.stdin.setRawMode(true).on("data", (bytes: Buffer) => {
    const text = bytes.toString();
    told.typed += text;
    for (let rest = text; rest;) {
      const pasted = rest.startsWith("\x1b[200~"), end = pasted ? rest.indexOf("\x1b[201~") + 6 : rest.startsWith("\x1b[") ? 3 : 1;
      const input = rest.slice(0, end);
      rest = rest.slice(end);
      if (!pasted) press(input);
      else if (deaf === "paste") deaf = undefined;
      else if (!open) {
        draft += before + input.slice(6, -6).replaceAll("\r", "\n");
        before = "";
        if (moves) { said = moves; moves = undefined; process.stdout.write("\x1b[3J"); }
        if (deaf !== "enter" && interrupt.length) surprise(); else draw();
      }
    }
  });
  Bun.serve({
    unix: process.argv[2]!,
    async fetch(request) {
      const orders = await request.json() as Orders;
      if (orders.after !== undefined) after = orders.after;
      if (orders.moves) moves = orders.moves;
      if (orders.said) { said = orders.said; process.stdout.write("\x1b[3J"); }
      if (orders.draft !== undefined) draft = orders.draft;
      if (orders.before) before = orders.before;
      if (orders.views) views = orders.views;
      if (orders.behind) behind = orders.behind;
      if (orders.holds) held = [];
      if (orders.deaf) deaf = orders.deaf;
      if (orders.interrupt) interrupt = orders.interrupt;
      if (orders.working !== undefined) { working = orders.working; report(); }
      if (orders.ask) { asks = orders.ask; await show(); } else draw();
      await reported;
      return Response.json(told);
    },
  });
  process.stdout.write("\x1b[?2004h");
  report();
  draw();
}

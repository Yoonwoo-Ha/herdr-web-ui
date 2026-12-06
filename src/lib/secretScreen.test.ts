import { describe, expect, test } from "bun:test";
import { testTerminal, type TestTerminal } from "./ghostty/testTerminal.test-support.ts";
import { FrameGate } from "./inputRow.ts";
import { createSecretScreen, throttledReads } from "./secretScreen.ts";

const parse = (term: TestTerminal, data: string): Promise<void> => new Promise((resolve) => term.write(data, resolve));

/** What herdr's attach sends before its first screen: the alternate screen, where a resize joins no rows, and no wrap. */
const SETUP = "\x1b[?1049h\x1b[?7l";

/**
 * One screen as herdr's attach stream draws it: inside a synchronized update, every row at its own place with
 * every cell written, and the cursor last. No row is a wrapped continuation of the one above.
 */
const frame = (cols: number, rows: string[], [row, column]: [number, number]): string =>
  `\x1b[?2026h\x1b[?25l${rows.map((text, index) => `\x1b[${index + 1};1H${text.padEnd(cols)}`).join("")}\x1b[${row + 1};${column + 1}H\x1b[?25h\x1b[?2026l`;

const GIT = "Password for 'https://alice@github.com':";

describe("read off libghostty's screen", () => {
  const terminal = (cols: number, rows = 10, scrollback = 0) => testTerminal({ cols, rows, scrollback });
  const attached = async (cols: number, rows = 10): Promise<TestTerminal> => {
    const term = await terminal(cols, rows);
    await parse(term, SETUP);
    return term;
  };

  test("sudo's pwfeedback stars after the prompt leave it asking, so the keys typed stay secret", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    const SUDO = "[sudo] password for alice:";
    try {
      await parse(term, frame(80, ["$ sudo true", `${SUDO} `, ""], [1, 27]));
      expect(screen.read("a")).toBe(SUDO);
      await parse(term, frame(80, ["$ sudo true", `${SUDO} ***`, ""], [1, 30]));
      expect(screen.read("a")).toBe(SUDO);
      // control: once answered the cursor leaves the line, and the starred prompt asks no more
      await parse(term, frame(80, ["$ sudo true", `${SUDO} ***`, ""], [2, 0]));
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
  });

  test("peek finds a prompt by the screen's text alone and keeps nothing: a prompt whose cursor it caught still asks once the cursor goes below it", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    try {
      // `echo "Password:"; read -s`: caught mid-redraw with the cursor on the prompt, then drawn with it on the line below
      await parse(term, frame(80, ["$ ./login", "Password: ", "", ""], [1, 10]));
      expect(screen.peek()).toBe("Password:");
      await parse(term, frame(80, ["$ ./login", "Password: ", "", ""], [2, 0]));
      expect(screen.read("a")).toBe("Password:");
    } finally { term.dispose(); }
  });

  test("a prompt asks while the cursor is on its line, and is answered once the cursor has left it", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, frame(80, ["$ git push", `${GIT} `, "", ""], [1, 41]));
      expect(screen.read("a")).toBe(GIT);
      await parse(term, frame(80, ["$ git push", `${GIT} `, "", ""], [2, 0]));
      expect(screen.read("a")).toBeNull();
      await parse(term, frame(80, ["$ git push", `${GIT} `, `${GIT} `, ""], [2, 41]));
      expect(screen.read("a")).toBe(GIT);
      // at the screen's last row the answer's line break scrolls the prompt up, which herdr redraws a row higher
      await parse(term, frame(80, ["a", "b", "c", "d", "e", "f", "g", "h", "$ git push", `${GIT} `], [9, 41]));
      expect(screen.read("a")).toBe(GIT);
      await parse(term, frame(80, ["b", "c", "d", "e", "f", "g", "h", "$ git push", `${GIT} `, ""], [9, 0]));
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
  });

  test("an unsettled redraw can reveal a prompt but cannot dismiss it", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, frame(80, [GIT], [0, GIT.length]));
      expect(screen.read("a", false)).toBe(GIT);
      await parse(term, frame(80, ["", ""], [0, 0]));
      expect(screen.read("a", false)).toBe(GIT);
      await parse(term, frame(80, [GIT, ""], [1, 0]));
      expect(screen.read("a", false)).toBe(GIT);
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
  });

  test("a split core history paint keeps an unanswered prompt, but unframed live output can dismiss it", async () => {
    const term = await terminal(80);
    const screen = createSecretScreen(term, () => true);
    const gate = new FrameGate();
    const output = async (bytes: string): Promise<string | null> => {
      const stamp = gate.enqueue(bytes, true);
      await parse(term, bytes);
      gate.settle(stamp, true);
      return screen.read("a", gate.canDismissPrompt(stamp, "core"));
    };
    try {
      expect(await output("Password:")).toBe("Password:");
      gate.reset();
      expect(await output("\x1b[?1049l\x1b[3J\x1b[H\x1b[2J\x18\x1b[!p\x1b[?2026lold history\r\n")).toBe("Password:");
      expect(await output("\x1b[H\x1b[2JPassword:\x1b[?9001l")).toBe("Password:");
      // A core program can leave synchronized output open; later live output still reaches the reader.
      expect(await output("\x1b[?2026h\r\nDone")).toBeNull();
    } finally { term.dispose(); }
  });

  test("a resize reflow cannot dismiss a prompt even after the frame settles", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    const gate = new FrameGate();
    const output = async (bytes: string): Promise<string | null> => {
      const stamp = gate.enqueue(bytes, true);
      await parse(term, bytes);
      gate.settle(stamp, true);
      return screen.read("a", gate.canDismissPrompt(stamp, "terminal"));
    };
    try {
      expect(await output(frame(80, [GIT], [0, GIT.length]))).toBe(GIT);
      gate.resized();
      gate.reflowed();
      expect(await output("\x1b[H\x1b[2J")).toBe(GIT);
      expect(await output(frame(80, ["", ""], [0, 0]))).toBe(GIT);
      expect(await output(frame(80, ["Done", ""], [1, 0]))).toBeNull();
    } finally { term.dispose(); }
  });

  test("a resize reflow dismisses a prompt the program printed past, the last screen of a program that does not redraw", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    const gate = new FrameGate();
    const output = async (bytes: string): Promise<string | null> => {
      const stamp = gate.enqueue(bytes, true);
      await parse(term, bytes);
      gate.settle(stamp, true);
      return screen.read("a", gate.canDismissPrompt(stamp, "terminal") || (gate.reflowing && "reflow"));
    };
    const reflow = (rows: string[], cursor: [number, number]): Promise<string | null> => {
      gate.resized();
      gate.reflowed();
      return output(frame(80, rows, cursor));
    };
    try {
      expect(await output(frame(80, [GIT, ""], [0, GIT.length]))).toBe(GIT);
      // control: a reflow that only moved the cursor off the prompt, or drew nothing, proves no answer
      expect(await reflow([GIT, "", ""], [1, 0])).toBe(GIT);
      expect(await reflow(["", "", ""], [0, 0])).toBe(GIT);
      expect(await reflow([GIT, "Cancelled>", ""], [1, 10])).toBeNull();
      // sudo's pwfeedback stars stay on the prompt's row once the program printed below it
      const SUDO = "[sudo] password for alice:";
      expect(await output(frame(80, [`${SUDO} ***`, ""], [0, 30]))).toBe(SUDO);
      expect(await reflow([`${SUDO} ***`, "Cancelled>", ""], [1, 10])).toBeNull();
    } finally { term.dispose(); }
  });

  test("plain shell output can dismiss a prompt before the browser and shared grids agree", async () => {
    const term = await terminal(80);
    const screen = createSecretScreen(term, () => true);
    const gate = new FrameGate();
    const output = async (bytes: string): Promise<string | null> => {
      const stamp = gate.enqueue(bytes, false);
      await parse(term, bytes);
      gate.settle(stamp, false);
      return screen.read("a", gate.canDismissPrompt(stamp, "terminal"));
    };
    try {
      expect(await output("\r\nPassword:")).toBe("Password:");
      expect(await output("\r\n\x1b[38;5;214mrelease\x1b[0m $ ")).toBeNull();
    } finally { term.dispose(); }
  });

  test("plain demo output can dismiss a prompt after a synchronized recording and a resize", async () => {
    const term = await terminal(80);
    const screen = createSecretScreen(term, () => true);
    const gate = new FrameGate();
    const output = async (bytes: string): Promise<string | null> => {
      const stamp = gate.enqueue(bytes, true);
      await parse(term, bytes);
      gate.settle(stamp, true);
      return screen.read("a", gate.canDismissPrompt(stamp, "demo"));
    };
    try {
      expect(await output(frame(80, [GIT], [0, GIT.length]))).toBe(GIT);
      gate.resized();
      expect(await output("\x1b[?2026h\x1b[H\x1b[2J")).toBe(GIT);
      expect(await output(`${GIT}\x1b[?2026l`)).toBe(GIT);
      gate.resized();
      expect(await output("\r\nrelease $ ")).toBeNull();
    } finally { term.dispose(); }
  });

  test("a mirrored prompt remains until a settled screen no longer shows it", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => false);
    try {
      await parse(term, frame(80, [GIT, ""], [1, 0]));
      expect(screen.read("a", false)).toBe(GIT);
      await parse(term, frame(80, ["", ""], [0, 0]));
      expect(screen.read("a", false)).toBe(GIT);
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
  });

  test("a prompt printed with its line break and read on the row below asks, whose cursor was never on it", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, frame(80, ["$ ./setup.sh", "Password:", "", ""], [2, 0]));
      expect(screen.read("a")).toBe("Password:");
      await parse(term, frame(80, ["$ ./setup.sh", "Password:", "", ""], [2, 0]));
      expect(screen.read("a")).toBe("Password:");
    } finally { term.dispose(); }
  });

  test("what was seen of one pane's prompt says nothing of the next pane's", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, frame(80, ["$ ./setup.sh", "Password: ", "", ""], [1, 10]));
      expect(screen.read("a")).toBe("Password:");
      term.reset();
      await parse(term, SETUP);
      await parse(term, frame(80, ["$ ./setup.sh", "Password:", "", ""], [2, 0]));
      expect(screen.read("b")).toBe("Password:");
    } finally { term.dispose(); }
  });

  test("an answered prompt stays answered when its own pane's screen is drawn again", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, SETUP + frame(80, ["$ git push", `${GIT} `, "", ""], [1, 41]));
      expect(screen.read("a")).toBe(GIT);
      await parse(term, frame(80, ["$ git push", `${GIT} `, "", ""], [2, 0]));
      expect(screen.read("a")).toBeNull();
      await parse(term, "\x1bc");
      await parse(term, SETUP + frame(80, ["$ git push", `${GIT} `, "", ""], [2, 0]));
      expect(screen.read("a")).toBeNull();
      await parse(term, SETUP + frame(80, ["$ git push", `${GIT} `, "", ""], [2, 0]));
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
  });

  test("an answered prompt stays answered when the pane's width changes and the line above it is drawn another way", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    const command = "alice@laptop:~/work/some-project (main)$ git push";
    try {
      await parse(term, frame(80, [command, "Password: ", "", ""], [1, 10]));
      expect(screen.read("a")).toBe("Password:");
      await parse(term, frame(80, [command, "Password: ", "", ""], [2, 0]));
      expect(screen.read("a")).toBeNull();
      term.resize(40, 10);
      await parse(term, frame(40, [command.slice(0, 40), command.slice(40), "Password: ", "", ""], [3, 0]));
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
  });

  test("an answered prompt stays answered when the line above it scrolls off the screen", async () => {
    const term = await attached(80, 2);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, frame(80, ["$ sudo true", "Password: "], [1, 10]));
      expect(screen.read("a")).toBe("Password:");
      await parse(term, frame(80, ["Password: ", ""], [1, 0]));
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
  });

  test("a prompt of the same words printed below an answered one is another asking", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, frame(80, ["$ ./ask", "Password: ", "", "", ""], [1, 10]));
      expect(screen.read("a")).toBe("Password:");
      await parse(term, frame(80, ["$ ./ask", "Password: ", "Password:", "", ""], [3, 0]));
      expect(screen.read("a")).toBe("Password:");
      await parse(term, frame(80, ["$ ./ask", "Password: ", "Password:", "", ""], [3, 0]));
      expect(screen.read("a")).toBe("Password:");
    } finally { term.dispose(); }
  });

  test("a third prompt of the same words, read below its line, is not the second one answered", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, frame(80, ["$ ./ask", "Password: ", "", "", "", ""], [1, 10]));
      expect(screen.read("a")).toBe("Password:");
      await parse(term, frame(80, ["$ ./ask", "Password: ", "Password: ", "", "", ""], [2, 10]));
      expect(screen.read("a")).toBe("Password:");
      await parse(term, frame(80, ["$ ./ask", "Password: ", "Password: ", "", "", ""], [3, 0]));
      expect(screen.read("a")).toBeNull();
      await parse(term, frame(80, ["$ ./ask", "Password: ", "Password: ", "Password:", "", ""], [4, 0]));
      expect(screen.read("a")).toBe("Password:");
    } finally { term.dispose(); }
  });

  test("an answered prompt under others of its words stays answered when the first of them scrolls off", async () => {
    const term = await attached(80, 3);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, frame(80, ["Password: ", "Password: ", "Password: "], [2, 10]));
      expect(screen.read("a")).toBe("Password:");
      await parse(term, frame(80, ["Password: ", "Password: ", ""], [2, 0]));
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
  });

  test("a prompt herdr draws over two rows, printed again below an answered one, is not told from it, as before", async () => {
    const term = await attached(30);
    const screen = createSecretScreen(term, () => true);
    const [first, second] = [GIT.slice(0, 30), GIT.slice(30)];
    try {
      await parse(term, frame(30, ["$ git push", first, `${second} `, "", "", "", ""], [2, 11]));
      expect(screen.read("a")).toBe(GIT);
      await parse(term, frame(30, ["$ git push", first, `${second} `, "", "", "", ""], [3, 0]));
      expect(screen.read("a")).toBeNull();
      await parse(term, frame(30, ["$ git push", first, `${second} `, first, second, "", ""], [5, 0]));
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
  });

  test("an answered prompt stays answered while a line above it changes", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, frame(80, ["[0] 0:bash*                                                  12:34", "$ git push", `${GIT} `, ""], [2, 41]));
      expect(screen.read("a")).toBe(GIT);
      await parse(term, frame(80, ["[0] 0:bash*                                                  12:34", "$ git push", `${GIT} `, ""], [3, 0]));
      expect(screen.read("a")).toBeNull();
      await parse(term, frame(80, ["[0] 0:bash*                                                  12:35", "$ git push", `${GIT} `, ""], [3, 0]));
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
  });

  test("a prompt that went away and is printed again, read below its line, asks", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, frame(80, ["$ ./ask", "Password: ", "", "", ""], [1, 10]));
      expect(screen.read("a")).toBe("Password:");
      await parse(term, frame(80, ["$ ./ask", "Password: ", "", "", ""], [2, 0]));
      expect(screen.read("a")).toBeNull();
      await parse(term, frame(80, ["$ ./ask", "Password: ", "Wrong.", "", ""], [3, 0]));
      expect(screen.read("a")).toBeNull();
      await parse(term, frame(80, ["$ ./ask", "Password: ", "Wrong.", "Password:", ""], [4, 0]));
      expect(screen.read("a")).toBe("Password:");
    } finally { term.dispose(); }
  });

  test("a row is read as wide as the pane is now, not as it was drawn when the pane was wider", async () => {
    // herdr draws on the alternate screen, where xterm keeps a row's cells past a narrower edge, and its redraw for
    // a new grid clears nothing
    const listing = ["-rw-r--r-- 1 alice alice  48213 Nov 11 10:02 quarterly-report-final.pdf", "-rw-r--r-- 1 alice alice   1178 Nov 11 10:02 notes-from-the-planning-call.txt"];
    const term = await attached(80, 8);
    const screen = createSecretScreen(term, () => true);
    const sudo = "[sudo] password for alice:";
    try {
      await parse(term, frame(80, ["$ ls -l", "total 56", ...listing, "$ cd work", "$ git status -s", "$ "], [6, 2]));
      expect(screen.read("a")).toBeNull();
      term.resize(40, 8);
      const narrow = [listing[0]!.slice(0, 40), listing[0]!.slice(40), listing[1]!.slice(0, 40), listing[1]!.slice(40)];
      await parse(term, frame(40, [...narrow, "$ cd work", "$ git status -s", "$ sudo true", `${sudo} `], [7, 27]));
      expect(screen.read("a")).toBe(sudo);
      await parse(term, frame(40, [...narrow.slice(1), "$ cd work", "$ git status -s", "$ sudo true", `${sudo} `, ""], [7, 0]));
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
    const git = await attached(80, 6);
    const gitScreen = createSecretScreen(git, () => true);
    try {
      await parse(git, frame(80, ["$ git push", `${GIT} `], [1, 41]));
      expect(gitScreen.read("a")).toBe(GIT);
      git.resize(30, 6);
      await parse(git, frame(30, ["$ git push", GIT.slice(0, 30), `${GIT.slice(30)} `], [2, 11]));
      expect(gitScreen.read("a")).toBe(GIT);
    } finally { git.dispose(); }
  });

  test("on a stream of the program's own bytes, a long line cut by the screen's top does not undo an answer", async () => {
    const term = await terminal(40, 8, 2000);
    const screen = createSecretScreen(term, () => true);
    const sudo = "[sudo] password for alice:";
    try {
      await parse(term, `$ cat notes\r\nremote: ${"x".repeat(267)}\r\n$ sudo -k true\r\n${sudo} `);
      expect(screen.read("a")).toBe(sudo);
      await parse(term, "\r\n");
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
  });

  test("on a stream of the program's own bytes, a wrapped prompt is answered by a line feed alone", async () => {
    // a herdr-core pane: xterm wraps the 40-column prompt at 30 columns itself and joins its rows
    const term = await terminal(30);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, `$ git push\r\n${GIT} `);
      expect(screen.read("a")).toBe(GIT);
      await parse(term, "\n");
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
    const edge = await terminal(40);
    const edgeScreen = createSecretScreen(edge, () => true);
    try {
      await parse(edge, `$ git push\r\n${GIT} `);
      expect(edgeScreen.read("a")).toBe(GIT);
      await parse(edge, "\r\n");
      expect(edgeScreen.read("a")).toBeNull();
    } finally { edge.dispose(); }
  });

  test("on a stream of the program's own bytes, a prompt whose wrapped row is erased is answered", async () => {
    // the trailing space of `Password: ` wraps onto a row of its own; erasing that row from its first column ends the wrap
    const term = await terminal(9);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, "Password: ");
      expect(screen.read("a")).toBe("Password:");
      await parse(term, "\r\x1b[K");
      expect(screen.read("a")).toBeNull();
    } finally { term.dispose(); }
  });

  test("on a stream of the program's own bytes, a prompt printed over an erased wrapped row asks", async () => {
    // a line editor redraws its line: the row the long line wrapped onto is erased whole and the prompt printed there
    const term = await terminal(20);
    const screen = createSecretScreen(term, () => true);
    try {
      await parse(term, `${"x".repeat(20)}more\r\x1b[2KPassword: `);
      expect(screen.read("a")).toBe("Password:");
    } finally { term.dispose(); }
  });

  test("a program's switch to 132 columns leaves the pane at its original width", async () => {
    const term = await terminal(40);
    const screen = createSecretScreen(term, () => true);
    try {
      const long = "Password for 'https://alice@git.example.com':";
      await parse(term, `\x1b[?40h\x1b[?3h$ git push\r\n${long} `);
      expect(screen.read("a")).toBe(long);
    } finally { term.dispose(); }
  });

  test("a herdr-core flood is read a few times, and a key typed under a prompt that came within the gap still finds it", async () => {
    const term = await terminal(80, 10, 100);
    const screen = createSecretScreen(term, () => true);
    let at = 0;
    const due = new Map<number, { at: number; run: () => void }>();
    let ids = 0;
    const timers = {
      now: () => at,
      setTimeout: (run: () => void, ms: number) => { due.set(++ids, { at: at + ms, run }); return ids; },
      clearTimeout: (id: unknown) => { due.delete(id as number); },
    };
    const advance = (ms: number): void => {
      at += ms;
      for (const [id, task] of [...due]) if (task.at <= at) { due.delete(id); task.run(); }
    };
    const reads = throttledReads(50, timers);
    let count = 0;
    let secret = null as string | null;
    const read = (): void => reads.read(() => { count++; secret = screen.read("a"); });
    try {
      for (let line = 0; line < 2000; line++) {
        await parse(term, `${line}\r\n`);
        read();
        advance(0.1);
      }
      // the first chunk read at once, then one read per 50 ms of the 200 ms flood
      expect(count).toBeLessThanOrEqual(5);
      advance(50);
      const flood = count;
      await parse(term, `$ git push\r\n${GIT} `);
      read();
      expect(count).toBe(flood);
      expect(secret).toBeNull();
      // a key typed now: whatever judges it reads the screen first
      reads.now();
      expect(count).toBe(flood + 1);
      expect(secret).toBe(GIT);
      // the answer, printed within the gap that read began: read when the gap ends
      advance(10);
      await parse(term, "\r\nworking\r\n");
      read();
      expect(count).toBe(flood + 1);
      expect(secret).toBe(GIT);
      // nobody typed: the gap's last read runs when it ends, on the screen parsed by then
      advance(50);
      expect(count).toBe(flood + 2);
      expect(secret).toBeNull();
    } finally { term.dispose(); }
  });

  test("once a prompt is seen every screen is read: a prompt asked again after a clear is not taken as answered", async () => {
    const each = await attached(80);
    const gated = await attached(80);
    const perChunk = createSecretScreen(each, () => true);
    const screen = createSecretScreen(gated, () => true);
    let at = 0;
    const due = new Map<number, { at: number; run: () => void }>();
    let ids = 0;
    const reads = throttledReads(50, {
      now: () => at,
      setTimeout: (run: () => void, ms: number) => { due.set(++ids, { at: at + ms, run }); return ids; },
      clearTimeout: (id: unknown) => { due.delete(id as number); },
    });
    let secret = null as string | null;
    // the mount's rule: throttled only while no prompt is seen
    const read = (): void => {
      if (screen.idle()) reads.read(() => { secret = screen.read("a"); });
      else { reads.now(); secret = screen.read("a"); }
    };
    try {
      // asked with the cursor on the prompt, answered, the screen cleared, and asked again below a prompt printed with its
      // line break, all within one gap
      let expected = null as string | null;
      for (const step of ["$ ./ask\r\nPassword: ", "\r\n", "\x1b[2J\x1b[H", "Password:\r\n"]) {
        await parse(each, step);
        await parse(gated, step);
        expected = perChunk.read("a");
        read();
        at += 1;
      }
      // a key typed now is judged on what reading every chunk says: the new asking, not the answered one
      reads.now();
      expect(expected).toBe("Password:");
      expect(secret).toBe(expected);
    } finally { each.dispose(); gated.dispose(); }
  });

  test("a pane whose cursor is not known keeps its prompt while it is the last text", async () => {
    const term = await attached(80);
    const screen = createSecretScreen(term, () => false);
    try {
      await parse(term, frame(80, ["$ git push", `${GIT} `, "", ""], [1, 41]));
      expect(screen.read("a")).toBe(GIT);
      await parse(term, frame(80, ["$ git push", `${GIT} `, "", ""], [2, 0]));
      expect(screen.read("a")).toBe(GIT);
    } finally { term.dispose(); }
  });
});

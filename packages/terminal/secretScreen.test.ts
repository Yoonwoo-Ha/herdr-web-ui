import { describe, expect, test } from "bun:test";
import { testTerminal, type TestTerminal } from "./ghostty/testTerminal.test-support.ts";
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

  function checkFrames(term: TestTerminal) {
    const screen = createSecretScreen(term, () => true);
    return async (rows: string[], cursor: [number, number], expected: string | null) => {
      await parse(term, frame(term.cols, rows, cursor));
      expect(screen.read("a"), `cursor ${cursor.join(", ")} on ${rows.join(" | ")}`).toBe(expected);
    };
  }

  test("sudo's pwfeedback stars after the prompt leave it asking, so the keys typed stay secret", async () => {
    using term = await attached(80);
    const show = checkFrames(term);
    const SUDO = "[sudo] password for alice:";
    await show(["$ sudo true", `${SUDO} `, ""], [1, 27], SUDO);
    await show(["$ sudo true", `${SUDO} ***`, ""], [1, 30], SUDO);
    // control: once answered the cursor leaves the line, and the starred prompt asks no more
    await show(["$ sudo true", `${SUDO} ***`, ""], [2, 0], null);
  });

  test("peek finds a prompt by the screen's text alone and keeps nothing: a prompt whose cursor it caught still asks once the cursor goes below it", async () => {
    using term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    // `echo "Password:"; read -s`: caught mid-redraw with the cursor on the prompt, then drawn with it on the line below
    await parse(term, frame(80, ["$ ./login", "Password: ", "", ""], [1, 10]));
    expect(screen.peek()).toBe("Password:");
    await parse(term, frame(80, ["$ ./login", "Password: ", "", ""], [2, 0]));
    expect(screen.read("a")).toBe("Password:");
  });

  test("a prompt asks while the cursor is on its line, and is answered once the cursor has left it", async () => {
    using term = await attached(80);
    const show = checkFrames(term);
    await show(["$ git push", `${GIT} `, "", ""], [1, 41], GIT);
    await show(["$ git push", `${GIT} `, "", ""], [2, 0], null);
    await show(["$ git push", `${GIT} `, `${GIT} `, ""], [2, 41], GIT);
    // at the screen's last row the answer's line break scrolls the prompt up, which herdr redraws a row higher
    await show(["a", "b", "c", "d", "e", "f", "g", "h", "$ git push", `${GIT} `], [9, 41], GIT);
    await show(["b", "c", "d", "e", "f", "g", "h", "$ git push", `${GIT} `, ""], [9, 0], null);
  });

  test("an unsettled redraw can reveal a prompt but cannot dismiss it", async () => {
    using term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    await parse(term, frame(80, [GIT], [0, GIT.length]));
    expect(screen.read("a", false)).toBe(GIT);
    await parse(term, frame(80, ["", ""], [0, 0]));
    expect(screen.read("a", false)).toBe(GIT);
    await parse(term, frame(80, [GIT, ""], [1, 0]));
    expect(screen.read("a", false)).toBe(GIT);
    expect(screen.read("a")).toBeNull();
  });

  test("a mirrored prompt remains until a settled screen no longer shows it", async () => {
    using term = await attached(80);
    const screen = createSecretScreen(term, () => false);
    await parse(term, frame(80, [GIT, ""], [1, 0]));
    expect(screen.read("a", false)).toBe(GIT);
    await parse(term, frame(80, ["", ""], [0, 0]));
    expect(screen.read("a", false)).toBe(GIT);
    expect(screen.read("a")).toBeNull();
  });

  test("a prompt printed with its line break and read on the row below asks, whose cursor was never on it", async () => {
    using term = await attached(80);
    const show = checkFrames(term);
    await show(["$ ./setup.sh", "Password:", "", ""], [2, 0], "Password:");
    await show(["$ ./setup.sh", "Password:", "", ""], [2, 0], "Password:");
  });

  /** The screens `echo "Password:"; read -s` draws when its line break comes a frame after its words, as a pty hands them over. */
  const LOGIN = ["$ ./login", "Password:", "", ""];
  const quick = async () => {
    const term = await attached(80);
    const page = { at: 1_000, sent: 0 };
    const screen = createSecretScreen(term, () => true, { now: () => page.at, inputs: () => page.sent });
    const show = async (rows: string[], cursor: [number, number]): Promise<string | null> => {
      await parse(term, frame(80, rows, cursor));
      return screen.read("a");
    };
    return { term, page, show };
  };

  test("a prompt whose own line break is drawn a moment after its words still asks, and goes on asking", async () => {
    const { term, page, show } = await quick();
    using _ = term;
    expect(await show(LOGIN, [1, 9])).toBe("Password:");
    page.at += 40;
    expect(await show(LOGIN, [2, 0])).toBe("Password:");
    page.at += 60_000;
    expect(await show(LOGIN, [2, 0])).toBe("Password:");
    expect(await show(["$ ./login", "Password:", "", "Welcome"], [3, 7])).toBeNull();
  });

  test("a prompt whose own line break came a moment later is answered once this page sent something and the program went a line further, and asks anew when it is asked again", async () => {
    const { term, page, show } = await quick();
    using _ = term;
    // `echo "Password:"; echo; read -s; echo`: the cursor waits two lines below the words
    expect(await show(["$ ./login", "Password:", "", "", "", ""], [1, 9])).toBe("Password:");
    page.at += 40;
    expect(await show(["$ ./login", "Password:", "", "", "", ""], [2, 0])).toBe("Password:");
    page.at += 40;
    expect(await show(["$ ./login", "Password:", "", "", "", ""], [3, 0])).toBe("Password:");
    page.at += 2_000;
    page.sent++;
    // the answer is on its way: nothing on the screen says it was read
    expect(await show(["$ ./login", "Password:", "", "", "", ""], [3, 0])).toBe("Password:");
    expect(await show(["$ ./login", "Password:", "", "", "", ""], [4, 0])).toBeNull();
    page.at += 5_000;
    expect(await show(["$ ./login", "Password:", "", "", "", ""], [4, 0])).toBeNull();
    // a wrong one: the same words again, drawn together with their line breaks
    expect(await show(["$ ./login", "Password:", "", "", "Password:", "", "", ""], [6, 0])).toBe("Password:");
    page.sent++;
    expect(await show(["$ ./login", "Password:", "", "", "Password:", "", "", ""], [7, 0])).toBeNull();
  });

  test("a prompt this page answered at once is answered, and so is one that stood long enough for an answer from elsewhere", async () => {
    for (const answer of ["here", "elsewhere"] as const) {
      const { term, page, show } = await quick();
      using _ = term;
      expect(await show(LOGIN, [1, 9])).toBe("Password:");
      if (answer === "here") { page.at += 40; page.sent++; }
      else {
        // drawn again meanwhile: it stands since it was first seen
        page.at += 400;
        expect(await show(LOGIN, [1, 9])).toBe("Password:");
        page.at += 400;
      }
      expect(await show(LOGIN, [2, 0]), answer).toBeNull();
    }
  });

  test("what was seen of one pane's prompt says nothing of the next pane's", async () => {
    using term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    await parse(term, frame(80, ["$ ./setup.sh", "Password: ", "", ""], [1, 10]));
    expect(screen.read("a")).toBe("Password:");
    term.reset();
    await parse(term, SETUP);
    await parse(term, frame(80, ["$ ./setup.sh", "Password:", "", ""], [2, 0]));
    expect(screen.read("b")).toBe("Password:");
  });

  test("an answered prompt stays answered when its own pane's screen is drawn again", async () => {
    using term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    await parse(term, SETUP + frame(80, ["$ git push", `${GIT} `, "", ""], [1, 41]));
    expect(screen.read("a")).toBe(GIT);
    await parse(term, frame(80, ["$ git push", `${GIT} `, "", ""], [2, 0]));
    expect(screen.read("a")).toBeNull();
    await parse(term, "\x1bc");
    await parse(term, SETUP + frame(80, ["$ git push", `${GIT} `, "", ""], [2, 0]));
    expect(screen.read("a")).toBeNull();
    await parse(term, SETUP + frame(80, ["$ git push", `${GIT} `, "", ""], [2, 0]));
    expect(screen.read("a")).toBeNull();
  });

  test("an answered prompt stays answered when the pane's width changes and the line above it is drawn another way", async () => {
    using term = await attached(80);
    const show = checkFrames(term);
    const command = "alice@laptop:~/work/some-project (main)$ git push";
    await show([command, "Password: ", "", ""], [1, 10], "Password:");
    await show([command, "Password: ", "", ""], [2, 0], null);
    term.resize(40, 10);
    await show([command.slice(0, 40), command.slice(40), "Password: ", "", ""], [3, 0], null);
  });

  test("an answered prompt stays answered when the line above it scrolls off the screen", async () => {
    using term = await attached(80, 2);
    const show = checkFrames(term);
    await show(["$ sudo true", "Password: "], [1, 10], "Password:");
    await show(["Password: ", ""], [1, 0], null);
  });

  test("a prompt of the same words printed below an answered one is another asking", async () => {
    using term = await attached(80);
    const show = checkFrames(term);
    await show(["$ ./ask", "Password: ", "", "", ""], [1, 10], "Password:");
    await show(["$ ./ask", "Password: ", "Password:", "", ""], [3, 0], "Password:");
    await show(["$ ./ask", "Password: ", "Password:", "", ""], [3, 0], "Password:");
  });

  test("a third prompt of the same words, read below its line, is not the second one answered", async () => {
    using term = await attached(80);
    const show = checkFrames(term);
    await show(["$ ./ask", "Password: ", "", "", "", ""], [1, 10], "Password:");
    await show(["$ ./ask", "Password: ", "Password: ", "", "", ""], [2, 10], "Password:");
    await show(["$ ./ask", "Password: ", "Password: ", "", "", ""], [3, 0], null);
    await show(["$ ./ask", "Password: ", "Password: ", "Password:", "", ""], [4, 0], "Password:");
  });

  test("an answered prompt under others of its words stays answered when the first of them scrolls off", async () => {
    using term = await attached(80, 3);
    const show = checkFrames(term);
    await show(["Password: ", "Password: ", "Password: "], [2, 10], "Password:");
    await show(["Password: ", "Password: ", ""], [2, 0], null);
  });

  test("a prompt herdr draws over two rows, printed again below an answered one, is not told from it, as before", async () => {
    using term = await attached(30);
    const show = checkFrames(term);
    const [first, second] = [GIT.slice(0, 30), GIT.slice(30)];
    await show(["$ git push", first, `${second} `, "", "", "", ""], [2, 11], GIT);
    await show(["$ git push", first, `${second} `, "", "", "", ""], [3, 0], null);
    await show(["$ git push", first, `${second} `, first, second, "", ""], [5, 0], null);
  });

  test("an answered prompt stays answered while a line above it changes", async () => {
    using term = await attached(80);
    const show = checkFrames(term);
    await show(["[0] 0:bash*                                                  12:34", "$ git push", `${GIT} `, ""], [2, 41], GIT);
    await show(["[0] 0:bash*                                                  12:34", "$ git push", `${GIT} `, ""], [3, 0], null);
    await show(["[0] 0:bash*                                                  12:35", "$ git push", `${GIT} `, ""], [3, 0], null);
  });

  test("a prompt that went away and is printed again, read below its line, asks", async () => {
    using term = await attached(80);
    const show = checkFrames(term);
    await show(["$ ./ask", "Password: ", "", "", ""], [1, 10], "Password:");
    await show(["$ ./ask", "Password: ", "", "", ""], [2, 0], null);
    await show(["$ ./ask", "Password: ", "Wrong.", "", ""], [3, 0], null);
    await show(["$ ./ask", "Password: ", "Wrong.", "Password:", ""], [4, 0], "Password:");
  });

  test("a row is read as wide as the pane is now, not as it was drawn when the pane was wider", async () => {
    // herdr draws on the alternate screen, where xterm keeps a row's cells past a narrower edge, and its redraw for
    // a new grid clears nothing
    const listing = ["-rw-r--r-- 1 alice alice  48213 Nov 11 10:02 quarterly-report-final.pdf", "-rw-r--r-- 1 alice alice   1178 Nov 11 10:02 notes-from-the-planning-call.txt"];
    using term = await attached(80, 8);
    const show = checkFrames(term);
    const sudo = "[sudo] password for alice:";
    await show(["$ ls -l", "total 56", ...listing, "$ cd work", "$ git status -s", "$ "], [6, 2], null);
    term.resize(40, 8);
    const narrow = [listing[0]!.slice(0, 40), listing[0]!.slice(40), listing[1]!.slice(0, 40), listing[1]!.slice(40)];
    await show([...narrow, "$ cd work", "$ git status -s", "$ sudo true", `${sudo} `], [7, 27], sudo);
    await show([...narrow.slice(1), "$ cd work", "$ git status -s", "$ sudo true", `${sudo} `, ""], [7, 0], null);
    using git = await attached(80, 6);
    const gitScreen = createSecretScreen(git, () => true);
    await parse(git, frame(80, ["$ git push", `${GIT} `], [1, 41]));
    expect(gitScreen.read("a")).toBe(GIT);
    git.resize(30, 6);
    await parse(git, frame(30, ["$ git push", GIT.slice(0, 30), `${GIT.slice(30)} `], [2, 11]));
    expect(gitScreen.read("a")).toBe(GIT);
  });

  test("on a stream of the program's own bytes, a long line cut by the screen's top does not undo an answer", async () => {
    using term = await terminal(40, 8, 2000);
    const screen = createSecretScreen(term, () => true);
    const sudo = "[sudo] password for alice:";
    await parse(term, `$ cat notes\r\nremote: ${"x".repeat(267)}\r\n$ sudo -k true\r\n${sudo} `);
    expect(screen.read("a")).toBe(sudo);
    await parse(term, "\r\n");
    expect(screen.read("a")).toBeNull();
  });

  test.each([[30, "\n"], [40, "\r\n"]] as const)("a live prompt wrapped at %i columns is answered by a line feed alone", async (cols, feed) => {
    using term = await terminal(cols);
    const screen = createSecretScreen(term, () => true);
    await parse(term, `$ git push\r\n${GIT} `);
    expect(screen.read("a")).toBe(GIT);
    await parse(term, feed);
    expect(screen.read("a")).toBeNull();
  });

  test("on a stream of the program's own bytes, a prompt whose wrapped row is erased is answered", async () => {
    // the trailing space of `Password: ` wraps onto a row of its own; erasing that row from its first column ends the wrap
    using term = await terminal(9);
    const screen = createSecretScreen(term, () => true);
    await parse(term, "Password: ");
    expect(screen.read("a")).toBe("Password:");
    await parse(term, "\r\x1b[K");
    expect(screen.read("a")).toBeNull();
  });

  test("on a stream of the program's own bytes, a prompt printed over an erased wrapped row asks", async () => {
    // a line editor redraws its line: the row the long line wrapped onto is erased whole and the prompt printed there
    using term = await terminal(20);
    const screen = createSecretScreen(term, () => true);
    await parse(term, `${"x".repeat(20)}more\r\x1b[2KPassword: `);
    expect(screen.read("a")).toBe("Password:");
  });

  test("a program's switch to 132 columns leaves the pane at its original width", async () => {
    using term = await terminal(40);
    const screen = createSecretScreen(term, () => true);
    const long = "Password for 'https://alice@git.example.com':";
    await parse(term, `\x1b[?40h\x1b[?3h$ git push\r\n${long} `);
    expect(screen.read("a")).toBe(long);
  });

  function promptClock() {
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
    return { reads, advance };
  }

  test("a herdr-core flood is read a few times, and a key typed under a prompt that came within the gap still finds it", async () => {
    using term = await terminal(80, 10, 100);
    const screen = createSecretScreen(term, () => true);
    const { reads, advance } = promptClock();
    let count = 0;
    let secret = null as string | null;
    const read = (): void => reads.read(() => { count++; secret = screen.read("a"); });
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
  });

  test("once a prompt is seen every screen is read: a prompt asked again after a clear is not taken as answered", async () => {
    using term = await attached(80);
    const screen = createSecretScreen(term, () => true);
    const { reads, advance } = promptClock();

    let secret = null as string | null;
    // the mount's rule: throttled only while no prompt is seen
    const read = (): void => {
      if (screen.idle()) reads.read(() => { secret = screen.read("a"); });
      else { reads.now(); secret = screen.read("a"); }
    };
    // asked with the cursor on the prompt, answered, the screen cleared, and asked again below a prompt printed with its
    // line break, all within one gap
    for (const step of ["$ ./ask\r\nPassword: ", "\r\n", "\x1b[2J\x1b[H", "Password:\r\n"]) {
      await parse(term, step);
      read();
      advance(1);
    }
    // A key typed now must be protected by the new prompt.
    reads.now();
    expect(secret).toBe("Password:");
  });

  test("a pane whose cursor is not known keeps its prompt while it is the last text", async () => {
    using term = await attached(80);
    const screen = createSecretScreen(term, () => false);
    await parse(term, frame(80, ["$ git push", `${GIT} `, "", ""], [1, 41]));
    expect(screen.read("a")).toBe(GIT);
    await parse(term, frame(80, ["$ git push", `${GIT} `, "", ""], [2, 0]));
    expect(screen.read("a")).toBe(GIT);
  });
});

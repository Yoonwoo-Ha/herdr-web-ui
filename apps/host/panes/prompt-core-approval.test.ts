import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { holdingCore, PAINTS } from "../core/holding-core.fake.ts";
import { answer, card, withPane, type Pane } from "./prompt.answers.fixture.ts";

// An approval's key on herdr-core: hc holds one sent by name until nobody has typed for 3 s and presses it on what is
// there by then, and the attach that a key goes on at once takes time as well. omp can show its next call meanwhile.
const omp = (command: string, cursor = 0): string => {
  const lines = readFileSync(new URL("../fixtures/omp-approval-18.13.2-unicode-wide.txt", import.meta.url), "utf8").replaceAll("ls -la", command).split("\n");
  const top = lines.findIndex((line) => line.startsWith("│ ❯ Approve "));
  return lines.map((line, index) => index < top || index > top + 2 ? line : `│ ${index - top === cursor ? "❯" : " "} ${line.slice(4)}`).join("\n");
};
const FIRST = omp("ls -la"), OTHER = omp("rm -rf");

/** omp's first card in a pane on herdr-core; `pressed`: each key that reached omp, and the command its card asked about. */
async function onCore(hooks: (pane: Pane) => Partial<Parameters<typeof holdingCore>[1]>, run: (pane: Pane, pressed: string[]) => Promise<void>): Promise<void> {
  await withPane("omp", "blocked", FIRST, async (pane) => {
    const pressed: string[] = [];
    let cursor = 0;
    using core = holdingCore(join(pane.root, "core"), {
      herdr: join(pane.root, "herdr.sock"), ...hooks(pane),
      reached: (key) => {
        pressed.push(`${key} on ${/Command: (\S+)/.exec(pane.screen)?.[1]}`);
        if (key.includes("[B") || key.startsWith("down")) pane.screen = omp("ls -la", ++cursor);
      },
    });
    await run(pane, pressed);
    expect(core.input).toHaveLength(pressed.length);
  });
}

test.each([
  ["Approve", 0, PAINTS.kitty, ['"\\u001b[113;5u" on ls']],
  ["Approve, no keyboard mode asked", 0, PAINTS.legacy, ['"\\u0011" on ls']],
  ["Deny", 2, PAINTS.kitty, ['"\\u001b[27u" on ls']],
  ["Deny, no keyboard mode asked", 2, PAINTS.legacy, ['"\\u001b" on ls']],
  ["a row of its menu", 1, PAINTS.kitty, ['"\\u001b[B" on ls', '"\\r" on ls']],
  ["a row of its menu, no keyboard mode asked", 1, PAINTS.legacy, ['"\\u001b[B" on ls', '"\\r" on ls']],
] as const)("presses omp's approval key at once on herdr-core, never on the card that comes up later (%s)", async (_, option, paint, reached) => {
  await onCore((pane) => ({ paint, held: () => { pane.screen = OTHER; } }), async (_pane, pressed) => {
    expect(await answer((await card())!.id, { option_index: option })).toEqual({ status: 200, code: undefined });
    expect(pressed).toEqual([...reached]);
  });
});

test.each([["Approve", 0], ["Deny", 2]] as const)("presses no approval key once omp shows another card while the key's attach opens on herdr-core (%s)", async (_, option) => {
  await onCore((pane) => ({ painted: () => { pane.screen = OTHER; } }), async (pane, pressed) => {
    const first = (await card())!.id;
    expect(await answer(first, { option_index: option })).toEqual({ status: 409, code: "prompt_changed" });
    expect(pressed).toEqual([]);
    // the new card is answered as itself
    const second = (await card())!.id;
    expect(second).not.toBe(first);
    expect(await answer(second, { option_index: option })).toEqual({ status: 200, code: undefined });
    expect(pressed).toEqual([`${option === 0 ? '"\\u001b[113;5u"' : '"\\u001b[27u"'} on rm`]);
    expect(pane.sent).toEqual([]);
  });
});

test("presses no Enter on omp's menu once its cursor has moved while the key's attach opens on herdr-core", async () => {
  let attaches = 0;
  await onCore((pane) => ({ painted: () => { if (++attaches === 2) pane.screen = omp("ls -la", 0); } }), async (_pane, pressed) => {
    expect(await answer((await card())!.id, { option_index: 1 })).toEqual({ status: 409, code: "prompt_changed" });
    expect(pressed).toEqual(['"\\u001b[B" on ls']);
  });
});

const mark = (at: number, row: number, on: string): string => at === row ? on : " ";
/** Other agents' approvals: `draw` gives the card for a command, with its cursor on a row. */
const CARDS = {
  codex: (command: string, at = 0) => `\nWould you like to run the following command?\n${command}\n${mark(at, 0, "›")} 1. Yes, proceed\n${mark(at, 1, "›")} 2. Yes, and don't ask again for this command\n${mark(at, 2, "›")} 3. No, cancel\nPress enter to confirm or esc to cancel\n`,
  claude: (command: string, at = 0) => `\nBash command\n\n  ${command}\n  Fetch HTTP headers.\n\nThis command requires approval\n\nDo you want to proceed?\n${mark(at, 0, "❯")} 1. Yes\n${mark(at, 1, "❯")} 2. No\n\nEsc to cancel · Tab to amend · ctrl+e to explain\n`,
  copilot: (command: string) => readFileSync(new URL("../fixtures/copilot-1.0.109-run-command.txt", import.meta.url), "utf8").replaceAll("echo audit-check > out.txt", command),
};

test.each([
  ["codex", 1, ['"\\u001b[B" on 0', '"\\r" on 1']], ["claude", 1, ['"\\u001b[B" on 0', '"\\r" on 1']], ["copilot", 1, ['"\\u001b[27u" on 0']],
] as const)("presses %s's approval keys at once on herdr-core, none on a card that comes up while a key's attach opens", async (agent, option, keys) => {
  const draw = CARDS[agent];
  for (const changesAt of [null, ...keys.keys()]) await withPane(agent, "blocked", draw("echo first"), async (pane) => {
    let attaches = 0;
    const pressed: string[] = [];
    using core = holdingCore(join(pane.root, "core"), {
      herdr: join(pane.root, "herdr.sock"), held: () => { pane.screen = draw("echo other"); },
      painted: () => { if (attaches++ === changesAt) pane.screen = draw("echo other"); },
      reached: (key) => {
        pressed.push(`${key} on ${pane.screen === draw("echo first") ? 0 : pane.screen === draw("echo first", 1) ? 1 : "another card"}`);
        pane.screen = draw("echo first", 1);
      },
    });
    const id = (await card())!.id;
    expect(await answer(id, { option_index: option })).toEqual(changesAt === null ? { status: 200, code: undefined } : { status: 409, code: "prompt_changed" });
    expect(pressed).toEqual(keys.slice(0, changesAt ?? keys.length));
    expect(core.input).toHaveLength(pressed.length);
  });
});

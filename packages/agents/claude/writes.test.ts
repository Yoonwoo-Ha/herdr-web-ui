import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { writes } from "./writes.ts";

// what it makes of one look after the other stands beside each recording (../recordings.test.ts)
const recorded = (name: string): string[] => readFileSync(new URL(`recordings/2.1.357-writes-${name}.screens`, import.meta.url), "utf8").split("\n\f\n");

it("tells nothing of an answer whose beginning nobody saw", () => {
  const looks = recorded("marks-56"), read = writes(), last = looks.at(-1)!.split("\n");
  // the beginning has gone over the top
  const cut = last.slice(last.findIndex((line) => line.includes("큰 제목")) + 3).join("\n");
  expect(read(cut)).toBeNull();
  const seen = writes();
  for (const look of looks) seen(look);
  expect(seen(cut)?.text).toStartWith("# 큰 제목\n");
});

it("takes an earlier part of the conversation that somebody scrolled to for nothing that is written now", () => {
  const look = recorded("queued")[1]!, lines = look.split("\n");
  const last = lines.findIndex((line) => Bun.stripANSI(line).startsWith("─")) - 1;
  for (const pill of ["Jump to bottom · fn+↓ to scroll", "1 new message (ctrl+end) ↓"]) {
    expect(writes()(lines.with(last, `${" ".repeat(40)}${pill}`).join("\n"))).toBeNull();
  }
  expect(writes()(look)?.text).toStartWith("이 저장소는");
});

it("leaves out what stands beside the answer", () => {
  // the changes are shown in a view of its own, right of the line over the input
  const looks = recorded("marks-56"), beside = (look: string): string => look.split("\n").map((line, at) => /^─+$/.test(Bun.stripANSI(line)) ? line : `${line}\x1b[0m${" ".repeat(60 - Bun.stringWidth(line))}${at}  const known = receipts.get(id);`).join("\n");
  const alone = writes(), both = writes();
  for (const look of looks) expect(both(beside(look))).toEqual(alone(look));
});

it("keeps what it has of a long answer when the terminal gets another width", () => {
  const looks = recorded("table"), read = writes();
  let seen = read(looks[0]!);
  for (const look of looks.slice(1, 8)) seen = read(look);
  expect(read(looks[8]!.replace(/─{100,}/g, (rule) => rule.slice(20)))).toEqual(seen);
});

it("takes nothing that wakes the agent for its words", () => {
  const [rests, woken] = recorded("woken") as [string, string], news = "Monitor event: build 12: all 48 tests are green";
  for (const words of [news, "Goal check-in: background work still running", 'Agent "Count" was resumed by the user', "Claude Code has stopped checking on a background MCP task. Its outcome is not known."]) {
    const read = writes();
    read(rests);
    expect(read(woken.replace(news, words))).toBeNull();
  }
  const read = writes();
  read(rests);
  expect(read(woken.replace(news, "The build is green."))?.text).toStartWith("The build is green.");
});

it("takes a mark for the agent's only by its colour", () => {
  const look = recorded("queued")[1]!, grey = look.replaceAll("\x1b[38;2;255;255;255m●", "\x1b[38;2;168;168;168m●");
  expect(grey).not.toBe(look);
  expect(writes()(grey)).toBeNull();
});

it("tells nothing of an earlier answer that is made shorter", () => {
  const [before, look] = recorded("tools") as [string, string], short = look.replace("돌려 보겠습니다.", "돌려 보겠습니다. \x1b[0m\x1b[38;2;168;168;168m·\u00a0summary\x1b[0m");
  const read = writes();
  read(before);
  expect(read(short)).toBeNull();
  expect(read(look)).not.toBeNull();
});

it.each([true, false])("takes the same words after a repeated message for another answer (intermediate frame seen: %s)", (sampled) => {
  const [before, on] = recorded("tools") as [string, string], lines = on.split("\n");
  const message = lines.findIndex((line) => Bun.stripANSI(line).startsWith("❯ ")), answer = lines.findIndex((line) => Bun.stripANSI(line).startsWith("● "));
  // the same message was sent once more: it stands under the first answer, and then over the next one
  const sent = lines.toSpliced(answer + 1, 0, "", lines[message]!).join("\n");
  const next = lines.toSpliced(answer + 1, 0, "", lines[message]!, "", lines[answer]!, "", "  And one more thing.").join("\n");
  const read = writes();
  read(before);
  const first = read(on);
  if (sampled) expect(read(sent)).toBeNull();
  const second = read(next);
  expect(second?.text).toBe(`${first!.text}\n\nAnd one more thing.`);
  expect(second!.part).toBeGreaterThan(first!.part);
});

it("tells an answer whose own words end as the mark of a shortened one", () => {
  const [before, look] = recorded("tools") as [string, string], read = writes();
  read(before);
  expect(read(look.replace("돌려 보겠습니다.", "돌려 보겠습니다. ·\u00a0summary"))?.text).toEndWith("·\u00a0summary");
});

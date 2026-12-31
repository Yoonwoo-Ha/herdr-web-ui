import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { agentOf } from "./index.ts";
import { recordings } from "./recordings.ts";
import { answersOf } from "./screen.ts";

const letters = (text: string): string => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

test("each word on the card of a recorded dialog stands on a screen of that agent, or is told as Ovis's own, so that whoever reads it has it in their language (#1979)", () => {
  const screens = recordings().filter(({ file }) => /\.(?:txt|ansi)$/.test(file)).map((one) => ({ ...one, screen: readFileSync(one.file, "utf8") }));
  /** All that an agent writes, on each of its screens: a narrow pane cuts words that a wide one has. */
  const written = new Map<string, string>();
  for (const { agent, screen } of screens) written.set(agent.id, `${written.get(agent.id) ?? ""}|${Bun.stripANSI(screen).split("\n").map(letters).join("")}`);
  const own = screens.flatMap(({ agent, file, screen }) => {
    const asked = agentOf(agent.id)!.question?.(screen), rows = Bun.stripANSI(screen).split("\n");
    // the words of these are known by what they are, and in fewer columns every word is broken
    if (!asked || asked.sends || asked.away || asked.tool || Math.max(...rows.map((row) => Bun.stringWidth(row))) < 32) return [];
    const all = written.get(agent.id)!, ours: readonly string[] = asked.ours ?? [], wordsIn = (text: string): string[] => text.split(/\s+/).map(letters).filter(Boolean);
    // what stands together in a row or a column, and which words the last of it and the next to it have
    const cells = rows.flatMap((row, at) => row.split(/ {2,}|[│┃|]/).flatMap((cell) => { const words = wordsIn(cell); return words.length > 0 ? [{ at, words }] : []; })), pairs = new Set<string>();
    cells.forEach(({ at, words }, i) => { for (const next of cells.slice(i + 1)) if (next.at <= at + 1) pairs.add(`${words.at(-1)} ${next.words[0]}`); else break; });
    return [asked.text, asked.topic, asked.about, ...answersOf(asked).flatMap(({ label, detail }) => [label, detail])].flatMap((said) => ours.reduce((rest, one) => rest.replace(one, " "), said ?? "").split("\n")).flatMap((line) => {
      const words = wordsIn(line), stands = words.every((word, i) => all.includes(word) && (i === 0 || all.includes(words[i - 1]! + word) || pairs.has(`${words[i - 1]} ${word}`)));
      // or it is several rows of this screen, each as a whole
      return stands || cells.reduce((rest, { words }) => rest.startsWith(words.join("")) ? rest.slice(words.join("").length) : rest, words.join("")) === "" ? [] : [`${agent.id} ${basename(file)}: ${line}`];
    });
  });
  expect(own).toEqual([]);
});

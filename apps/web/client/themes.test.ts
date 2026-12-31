import { expect, it } from "bun:test";
import { LOW } from "./turning.ts";

const read = (file: string): Promise<string> => Bun.file(new URL(file, import.meta.url)).text(), HEX = "#[0-9a-f]{6}(?:[0-9a-f]{2})?";
const [codex, others, styles, brought, kinds, sites] = await Promise.all(["./themes.css", "./palettes.css", "./written.css", "./own-theme.css", "./kinds.ts", "./sites.ts"].map(read)) as [string, string, string, string, string, string], blocks = [...(codex + others).matchAll(/^(:root|\[data-theme.*\]) \{([^}]*--code:[^}]*)\}/gm)];
const themes = blocks.map(([, of, names]) => ({ of: of!, isLight: of!.includes("light"), colours: new Map([...names!.matchAll(new RegExp(`--([\\w-]+): (${HEX});`, "g"))].map(([, name, colour]) => [name!, colour!])) }));

type Colour = readonly number[];
const parts = (colour: string): Colour => [1, 3, 5, 7].map((at) => parseInt(colour.slice(at, at + 2) || "ff", 16));
/** What is seen of a colour on a ground, which may be seen through it. */
const over = (colour: string, ground: Colour): Colour => { const [r, g, b, a] = parts(colour); return [r!, g!, b!].map((part, i) => part * a! / 255 + ground[i]! * (1 - a! / 255)); };
const light = (colour: Colour): number => [.2126, .7152, .0722].reduce((sum, share, i) => { const part = colour[i]! / 255; return sum + share * (part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4); }, .05);
const apart = (one: Colour, other: Colour): number => { const [a, b] = [light(one), light(other)]; return Math.max(a, b) / Math.min(a, b); };

/** Where code stands, with the ground it has there: the page, and what has a ground of its own (written.css). */
const [dark, bright] = [/\n\.me, \.side, .* \{ --code: (\S+);/, /\n\[data-theme="light"\] :is\(\.me, \.side, .* \{ --code: (\S+);/].map((rule) => rule.exec(styles)![1]!);
function places(colours: Map<string, string>, isLight: boolean): [place: string, ground: Colour, code: Colour][] {
  const page = parts(colours.get("panel")!), own = isLight ? bright! : dark!;
  const others = ["bubble", "raised", "accent-soft", "done-soft", "working-soft", "blocked-soft"].map((name) => [name, over(colours.get(name)!, page)] as const);
  return [["page", page, over(colours.get("code")!, page)], ...others.map(([name, ground]): [string, Colour, Colour] => [name, ground, over(own, ground)])];
}

it("tells code from every ground it stands on by its own ground alone, and its words from that one, in every theme", () => {
  expect(themes).toHaveLength(10);
  const hard = themes.flatMap(({ of, isLight, colours }) => places(colours, isLight).flatMap(([place, ground, code]) => {
    const least = place.endsWith("-soft") ? 4.4 : 4.5, words = [...colours].filter(([name, colour]) => /^(?:s-.*|text|dim)$/.test(name) && apart(code, parts(colour)) < least).map(([name]) => name);
    const changed = ["done-soft", "blocked-soft"].filter((line) => place === "page" && apart(over(colours.get(line)!, code), parts(colours.get("text")!)) < 4.5);
    return [...apart(code, ground) < 1.05 ? ["the box"] : [], ...words, ...changed, ...apart(code, parts(colours.get("accent")!)) < 3 ? ["a sign that is pressed"] : []].map((what) => `${of} ${place}: ${what}`);
  }));
  expect(hard).toEqual([]);
});

it("does so in a theme that somebody brought along", () => {
  const share = Number(/--code: color-mix\(in srgb, var\(--strong\) (\d+)%, var\(--panel\)\);/.exec(brought)![1]) / 100;
  // Black, Dracula, Nord, GitHub light and Solarized light: the page and the strongest words on it
  for (const [page, strong] of [["#000000", "#ffffff"], ["#282a36", "#f8f8f2"], ["#2e3440", "#eceff4"], ["#ffffff", "#1f2328"], ["#fdf6e3", "#073642"]] as const) {
    const [ground, words] = [parts(page), parts(strong)];
    expect([page, apart(ground.slice(0, 3).map((part, i) => part + (words[i]! - part) * share), ground) > 1.05]).toEqual([page, true]);
  }
});

it("shows the sign of every kind of file, and of a site that is not in its own colour, on the page, on code and in a message, in every theme", () => {
  const tints = [...(kinds + sites).matchAll(new RegExp(`(\\w+)(?: =|:) tint\\("(${HEX})", "(${HEX})"\\)`, "g"))];
  expect(tints.length).toBeGreaterThan(9);
  const faint = themes.flatMap(({ of, isLight, colours }) => places(colours, isLight).filter(([place]) => place === "page" || place === "bubble").flatMap(([place, ground, code]) =>
    tints.filter(([, , onLight, onDark]) => [ground, code].some((under) => apart(parts(isLight ? onLight! : onDark!), under) < 3)).map(([, name]) => `${of} ${place}: ${name}`)));
  expect(faint).toEqual([]);
});

/** How far two colours are from each other on the wheel, in degrees. */
function turnBetween(one: Colour, other: Colour): number {
  const [a, b] = [one, other].map(([r, g, b]) => Math.atan2(Math.sqrt(3) * (g! - b!), 2 * r! - g! - b!) * 180 / Math.PI), far = Math.abs(a! - b!);
  return Math.min(far, 360 - far);
}

it("sees that an agent works wherever its ring stands, reads the words in that colour, and tells it from a question and from what is done, in every theme", () => {
  const wrong = themes.flatMap(({ of, colours }) => {
    const its = (name: string): string => colours.get(name)!, page = parts(its("panel")), list = over(its("chrome"), page), own = parts(its("working"));
    // the list with its rows, the closed list, the head of a pane, the tabs, and the chip below a chat, which says it in words too
    const grounds: [place: string, ground: Colour, least: number][] = [["list", list, 4.5], ...["row", "row-hover", "hover", "tab"].map((name): [string, Colour, number] => [name, over(its(name), list), 3]),
      ["head", page, 3], ["bg", parts(its("bg")), 3], ["pill", over(its("pill"), over(its("box"), page)), 3], ["chip", over(its("working-soft"), over(its("box"), page)), 4.5], ["chip on the page", over(its("working-soft"), page), 4.5]];
    return [...grounds.filter(([, ground, least]) => apart(own, ground) < least).map(([place]) => `${of} ${place}`),
      ...["blocked", "done"].filter((other) => turnBetween(own, parts(its(other))) < 25).map((other) => `${of}: as ${other}`)];
  });
  expect(wrong).toEqual([]);
});

it("tells work in the background from an agent at work by its colour, wherever the sign stands, in every theme", () => {
  const wrong = themes.flatMap(({ of, colours }) => {
    const its = (name: string): string => colours.get(name)!, page = parts(its("panel")), list = over(its("chrome"), page), own = parts(its("behind"));
    const grounds: [place: string, ground: Colour][] = [["list", list], ...["row", "row-hover", "hover", "tab"].map((name): [string, Colour] => [name, over(its(name), list)]), ["head", page], ["bg", parts(its("bg"))], ["pill", over(its("pill"), over(its("box"), page))]];
    return [...grounds.filter(([, ground]) => apart(own, ground) < 3).map(([place]) => `${of} ${place}`), ...["working", "blocked", "done"].filter((other) => turnBetween(own, parts(its(other))) < 25).map((other) => `${of}: as ${other}`)];
  });
  expect(wrong).toEqual([]);
});

it("reads what the signs of the Herdr app say, and tells its points from the ground, wherever they stand, in every theme", () => {
  const wrong = themes.flatMap(({ of, colours }) => {
    const its = (name: string): string => colours.get(name)!, page = parts(its("panel")), list = over(its("chrome"), page);
    const grounds: [place: string, ground: Colour][] = [["list", list], ...["row", "row-hover", "hover", "tab"].map((name): [string, Colour] => [name, over(its(name), list)]), ["head", page], ["bg", parts(its("bg"))]];
    return [...grounds.flatMap(([place, ground]) => apart(parts(its("faint")), ground) < 3 ? [`${of} ${place}: at rest`] : []),
      // it has a ground of its own on all of these (ALERTS in parts.tsx)
      ...its("panel").length !== 7 || apart(parts(its("blocked")), over(its("blocked-soft"), page)) < 4.5 ? [`${of}: needs you`] : [],
      // the heading over what is done
      ...apart(parts(its("behind")), list) < 4.5 ? [`${of}: done`] : []];
  });
  expect(wrong).toEqual([]);
});

it("sees the point of an agent at work in \"Earlier Ovis\" also while it is dim, and tells it from the ring of work in the background, whose middle is the ground, in every theme", () => {
  const wrong = themes.flatMap(({ of, colours }) => {
    const its = (name: string): string => colours.get(name)!, page = parts(its("panel")), list = over(its("chrome"), page), box = over(its("box"), page), own = parts(its("behind"));
    const grounds: [place: string, ground: Colour][] = [["list", list], ...["row", "row-hover", "hover", "tab"].map((name): [string, Colour] => [name, over(its(name), list)]), ["head", page], ["bg", parts(its("bg"))], ["chip", over(its("working-soft"), box)], ["chip on the page", over(its("working-soft"), page)]];
    return grounds.flatMap(([place, ground]) => {
      const full = apart(own, ground), dim = apart(ground.map((part, i) => part + LOW * (own[i]! - part)), ground);
      return full < 3 || dim < 2 ? [`${of} ${place}: ${full.toFixed(2)}, dim ${dim.toFixed(2)}`] : [];
    });
  });
  expect(wrong).toEqual([]);
});

it("reads the words that were found on their mark, in every theme", () => {
  const [, ground, words] = /\n::highlight\(found\) \{ background-color: var\(--([\w-]+)\); color: var\(--([\w-]+)\); \}/.exec(styles)!;
  expect(themes.filter(({ colours }) => apart(parts(colours.get(ground!)!), parts(colours.get(words!)!)) < 4.5).map(({ of }) => of)).toEqual([]);
});

it("reads what a message calls on its mark, in every theme", () => {
  const [, ground, words] = /\n::highlight\(called\) \{ background-color: var\(--([\w-]+)\); color: var\(--([\w-]+)\); \}/.exec(styles)!;
  expect(themes.filter(({ colours }) => apart(over(colours.get(ground!)!, over(colours.get("bubble")!, parts(colours.get("panel")!))), parts(colours.get(words!)!)) < 4.5).map(({ of }) => of)).toEqual([]);
});

it("has a colour for the names of files that is read wherever an answer or a message names one, in every theme", () => {
  const hard = themes.flatMap(({ of, isLight, colours }) => [...places(colours, isLight).map(([place, ground]) => [place, ground] as const), ["the head of a table", parts(colours.get("well")!)] as const]
    .map(([place, ground]) => [`${of} ${place}`, apart(parts(colours.get("file")!), ground)] as const).filter(([, found]) => found < 4.5));
  expect(hard).toEqual([]);
});

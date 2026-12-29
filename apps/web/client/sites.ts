import { marksOf, type Sign, tint, type Tint } from "./marks-of.ts";
import type { Site } from "./site-hosts.ts";

/**
 * The signs of sites that links lead to. They lie in the app, and nothing is asked of any server for them: that one would learn what a
 * chat names. Only of those whose owners let others show their sign beside a link, or give it under an open licence (THIRD_PARTY_NOTICES.md
 * says so of each, and which were left out for that). All others have the globe.
 */
const SIGNS = marksOf(import.meta.glob<string>("./sites/*.svg", { query: "?raw", import: "default", eager: true }));

/** Black where the site has it black: as the strongest words are, on a light ground and on a dark one. */
const PLAIN = tint("var(--strong)", "var(--strong)"), own = (colour: string): Tint => tint(colour, colour);
const TINTS: Partial<Record<Site, Tint>> = {
  youtube: own("#ff0000"), typescript: own("#3178c6"), svelte: own("#ff3e00"), storybook: own("#ff4785"), fastapi: own("#009688"), kubernetes: own("#326ce5"), kotlin: own("#7f52ff"), qiita: own("#55c500"),
  // on a light ground, or on a dark one, nobody would see their own
  react: tint("#1782a1", "#61dafb"), tailwindcss: tint("#0e7c93", "#06b6d4"), huggingface: tint("#92740b", "#ffd21e"), prettier: tint("#92740b", "#f7b93e"), android: tint("#168a3a", "#3ddc84"), sqlite: tint("#003b57", "#69b1ff"),
};
export const signOf = (site: Site): Sign => ({ svg: SIGNS.get(site)!, tint: TINTS[site] ?? PLAIN });

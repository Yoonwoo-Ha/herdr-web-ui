import { marksOf } from "./marks-of.ts";

const drawn = marksOf(import.meta.glob<string>("./marks/*.svg", { query: "?raw", import: "default", eager: true })), collie = drawn.get("collie")!;
/** The coats a Collie can have beside the brown one it is drawn in: ears, what is in them, head and eyes. */
const COATS: Record<string, readonly string[]> = { brown: [], gray: ["#666F7D", "#494F59", "#868F9C", "#40454E"], gold: ["#E4B140", "#B6861A", "#EBC570", "#9F7517"], black: ["#2D2D34", "#202025", "#393A43", "#1C1C21"] };
const BROWN = ["#A9622F", "#7A4320", "#D5843F", "#2E3A59"];
/** By name, as a Collie's `face` has them. */
export const FACES: readonly string[] = Object.keys(COATS);
/** The marks of all agents: a new one is its file, named by the agent's id. A Collie with a face of its own has that behind its id. */
export const MARKS: ReadonlyMap<string, string> = new Map([...drawn, ...Object.entries(COATS).map(([face, coat]) => [`collie-${face}`, coat.reduce((svg, colour, at) => svg.replaceAll(BROWN[at]!, colour), collie)] as const)]);

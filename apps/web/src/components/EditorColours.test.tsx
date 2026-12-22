import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act, createElement, StrictMode } from "react";
import type { Colours } from "../lib/editorColours.ts";
import { SYNC_HIGHLIGHT_LIMIT, type Runs } from "../lib/highlight.ts";
import * as offThread from "../lib/highlightOffThread.ts";
import { openPage } from "../lib/page.fixture.ts";
import { VIRTUAL_HIGHLIGHT_CHARS } from "../lib/sourcePreview.ts";
import { useEditorColours } from "./EditorColours.tsx";

/** What the highlighter was asked, answered when the test says so. In its place and not the worker's: a worker outlives the test that started it. */
let held: { source: string; resolve: (runs: Runs | null) => void; cancelled: boolean }[] = [];
const answer = (given: "colours" | "nothing" = "colours") => act(async () => {
  const { source, resolve } = held.at(-1)!;
  resolve(given === "nothing" ? null : { lengths: Uint32Array.of(source.length), roles: Uint8Array.of(1) });
  await Promise.resolve();
});
const asked = () => held.map(({ source }) => source.at(-1));

let highlighter: { mockRestore(): void };
let page: ReturnType<typeof openPage>;
let seen: Colours | null = null;
function Probe({ source, language }: { source: string; language: string | null }) {
  seen = useEditorColours(source, language);
  return null;
}
const draw = (source: string, language: string | null = "ts") => page.render(createElement(Probe, { source, language }));
const long = (end: string) => "x".repeat(SYNC_HIGHLIGHT_LIMIT) + end;

beforeEach(() => {
  held = [];
  highlighter = spyOn(offThread, "highlightRunsOffThread").mockImplementation((source) => {
    const { promise, resolve } = Promise.withResolvers<Runs | null>();
    const job = { source, resolve, cancelled: false };
    held.push(job);
    return { promise, cancel: () => { job.cancelled = true; resolve(null); return true; } };
  });
  page = openPage();
});
afterEach(async () => {
  await page.close();
  highlighter.mockRestore();
});

test("asks for one text at a time, then for the newest, and keeps the last colours until then", async () => {
  await draw(long("a"));
  expect(seen).toBeNull();
  for (const end of ["b", "c", "d"]) await draw(long(end));
  expect(asked()).toEqual(["a"]);
  await answer();
  expect(seen!.source).toBe(long("a"));
  expect(asked()).toEqual(["a", "d"]);
  await draw(long("e"));
  expect(seen!.source).toBe(long("a"));
  await answer();
  expect(seen!.source).toBe(long("d"));
  await answer();
  expect(seen!.source).toBe(long("e"));
  expect(asked()).toEqual(["a", "d", "e"]);
});

test("asks no more for a text the highlighter gave up on", async () => {
  await draw(long("a"));
  await answer("nothing");
  expect(seen).toBeNull();
  await draw(long("b"));
  expect(seen).toBeNull();
  expect(asked()).toEqual(["a"]);
});

test("colours a short text at once, and one with no language or past the limit never", async () => {
  await draw("const a = 1;");
  expect(seen!.source).toBe("const a = 1;");
  await draw("const a = 1;", null);
  expect(seen).toBeNull();
  await draw("x".repeat(VIRTUAL_HIGHLIGHT_CHARS + 1));
  expect(seen).toBeNull();
  expect(asked()).toEqual([]);
});

test("asks the worker for a short text too, where only the worker knows its language", async () => {
  await draw("fn a() {}", "rust");
  expect(asked()).toEqual(["}"]);
  await answer();
  expect(seen!.source).toBe("fn a() {}");
});

test("takes back what still waits for the worker when the editor closes, and only then", async () => {
  await draw(long("a"));
  await draw(long("b"));
  expect(held.map((job) => job.cancelled)).toEqual([false]);
  await page.render(null);
  expect(held.map((job) => job.cancelled)).toEqual([true]);
});

test("asks again after React's development check closes and opens it", async () => {
  await page.render(createElement(StrictMode, null, createElement(Probe, { source: long("a"), language: "ts" })));
  await answer();
  expect(seen!.source).toBe(long("a"));
});

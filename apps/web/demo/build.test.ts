import { expect, it } from "bun:test";
import { legacyDemoHtml } from "./build.ts";

it("keeps the legacy demo fallback link inside the demo", () => {
  const html = legacyDemoHtml();
  const base = html.match(/<base href="([^"]+)">/)?.[1];
  const fallback = html.match(/<a href="([^"]+)">Ovis demo<\/a>/)?.[1];
  expect(base).toBeDefined();
  expect(fallback).toBeDefined();
  expect(new URL(fallback!, new URL(base!, "https://demo.invalid/demo/app/")).pathname).toBe("/demo/");
});

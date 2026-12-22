/** The browser lane loads this before each script (bun --preload, scripts/ci-browser-parallel.ts). */
import { chromium } from "playwright-core";
import { watchLaunches } from "./still-page.ts";

watchLaunches(chromium, { stacks: process.env["OVIS_PAGE_STACKS"] === "1" });

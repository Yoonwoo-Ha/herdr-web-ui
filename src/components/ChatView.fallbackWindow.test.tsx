import { afterEach, beforeEach, expect, it } from "bun:test";
import { openPage, type Page } from "../lib/page.fixture.ts";

import { SettingsProvider } from "../lib/settings.ts";
import type { TranscriptMessage } from "../lib/transcript.ts";
import { ChatFallback } from "./ChatView.tsx";

let page: Page;
beforeEach(() => { page = openPage(); });
afterEach(async () => { await page.close(); });

const view = (messages: TranscriptMessage[]) => <SettingsProvider>
  <ChatFallback paneId="w1:p1" agent={null} visible messages={messages} outcomes={[]} restored={null} actions={null} skills={null} />
</SettingsProvider>;

// the fallback keys its rows by index: when the window moves by one message, a row that drew a
// question draws an answer, and the turn must draw the same hooks for both
it("keeps drawing a fallback transcript whose window moves by one message", async () => {
  await page.render(view([{ role: "user", text: "first question" }, { role: "agent", text: "first answer" }]));
  expect(page.container.textContent).toContain("first answer");
  await page.render(view([{ role: "agent", text: "first answer" }, { role: "user", text: "second question" }]));
  expect(page.container.textContent).toContain("first answer");
  expect(page.container.textContent).toContain("second question");
});

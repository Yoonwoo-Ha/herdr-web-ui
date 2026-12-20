/**
 * A pane's side question (`/btw`, components/SideQuestions.tsx) above its message box, in the composer's own frame, for
 * scripts/side-question-scroll-regression.ts: one card whose answer is far longer than the card, and with `?follow` one
 * whose follow-up's long answer sits below an earlier long answer. Each answer's last paragraph says it is the last.
 */
import React from "react";
import { createRoot } from "react-dom/client";
import "../apps/web/src/tailwind.css";
import "../apps/web/src/fonts/fonts.css";
import "../apps/web/src/styles.css";
import "../apps/web/src/components/Composer.css";
import { SideQuestions } from "../apps/web/src/components/SideQuestions.tsx";
import { sideQuestions } from "../apps/web/src/lib/sideQuestions.ts";
import { SettingsProvider } from "../apps/web/src/lib/settings.ts";
import { paneStorageId } from "../packages/protocol/machines.ts";

const PANE = "w1:p1";
const KEY = paneStorageId("local", PANE);
const long = (which: string): string => [
  ...Array.from({ length: 30 }, (_, index) => `Paragraph ${index + 1}: the retry loop waits 250 ms between attempts, doubles the wait each time, and gives up after the fifth.`),
  `This is the last paragraph of the ${which} answer.`,
].join("\n\n");

let asked = 0;
const id = sideQuestions.ask(KEY, "How does the retry loop work?", async () => ({ answer: long(asked++ === 0 ? "first" : "follow-up"), via: "fork", thread: "t1" }), () => {});
// after the first answer has settled and named its side conversation
if (new URLSearchParams(window.location.search).has("follow")) setTimeout(() => sideQuestions.follow(KEY, id, "And when does it give up?"));

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <SettingsProvider>
      <main className="flex h-[100dvh] flex-col bg-bg">
        <div className="min-h-0 flex-1" />
        <div className="composer">
          <SideQuestions paneId={PANE} onAddToMessage={() => {}} />
          <div className="h-[88px] rounded-xl bg-input" />
        </div>
      </main>
    </SettingsProvider>
  </React.StrictMode>,
);

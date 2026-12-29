import { FIRST } from "../../../packages/wire/first.ts";
import type { Drafts } from "./drafts.ts";
import { inWords } from "./earlier.ts";
import { inTime, STORE_MS } from "./kept.ts";
import { withNames } from "./labels.ts";
import { asDraft } from "./labels-files.ts";
import { toEarlier } from "./linked.ts";
import { isOpen, type Outbox, PASTED, within } from "./outbox.ts";
import { soon } from "./soon.ts";
import { say } from "./spoken.tsx";
import { askPage, screenAt } from "./way.ts";
import { language } from "./words.ts";

const CLOSED = { en: "The terminal of this link is closed. This is another one of its workspace.", ja: "このリンクのターミナルは閉じています。同じワークスペースの別のターミナルです。", zh: "此链接的终端已关闭。这是同一工作区中的另一个终端。", ko: "이 링크의 터미널은 닫혔어요. 같은 워크스페이스의 다른 터미널이에요." }[language];
const WORKSPACE_CLOSED = { en: "This workspace is not open any more.", ja: "このワークスペースはもう開いていません。", zh: "此工作区已关闭。", ko: "이 워크스페이스는 이제 없어요." }[language];
/** So long it stays, or until somebody presses it. */
const CLOSED_MS = 8_000;
let endLast = (): void => {};
/** Whoever writes next should know that it is not the one they came for. It goes with the screen it is about. */
export function tellClosed(workspace: boolean): void {
  const text = workspace ? WORKSPACE_CLOSED : CLOSED;
  endLast();
  const line = document.createElement("button");
  line.type = "button";
  line.className = "note fixed inset-x-3 top-[calc(4rem+var(--top))] z-1 mx-auto w-fit max-w-85 rounded-2xl bg-bg px-4 py-2.5 text-left text-sm text-text";
  line.textContent = text;
  const at = screenAt(location.href), over = Date.now() + CLOSED_MS, root = document.getElementById("root") ?? document.body;
  let gone = false, watch: MutationObserver | undefined;
  const end = endLast = (): void => { gone = true; watch?.disconnect(); clearInterval(timer); line.remove(); };
  const timer = setInterval(() => { if (Date.now() > over || screenAt(location.href) !== at) end(); }, 250);
  line.addEventListener("click", end);
  // inside #root before Note so a note lies over this passive hint (both on main and with #8196's z-order); wait for React's first commit so createRoot does not clear it
  const drawn = (): boolean => root.querySelector(":scope > :not(.boot)") !== null;
  if (root === document.body || drawn()) root.prepend(line);
  else {
    watch = new MutationObserver(() => { if (!gone && drawn()) { watch?.disconnect(); root.prepend(line); } });
    watch.observe(root, { childList: true });
  }
  say(text);
}

/** More than this its message box does not send. */
const MOST = 20_000;
/** So long the page of the PC may take. */
const PAGE_MS = 10_000;
/** Somebody went back to an Ovis of before. It does not know what still waits here: that stands in the message box of its pane there, and is never sent by itself. False, with nothing done, where the PC still hands out these screens, or nobody can tell which, as behind a proxy that keeps /v1 back: loaded again they would lead here again, without an end. */
export async function leave(outbox: Outbox, drafts: Drafts): Promise<boolean> {
  drafts.leaves = true;
  const isEarlier = await askPage("/", within(PAGE_MS)).then(async (page) =>
    page.ok && page.headers.get("content-type")?.includes("text/html") === true && !(await page.text()).includes(`name="${FIRST}"`),
  ).catch(() => false);
  if (!isEarlier) return drafts.leaves = false;
  // what the screens have still to write down as they go
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  const hand = async (): Promise<void> => {
    let over = false;
    const give = async (loose: boolean): Promise<true> => {
      for (const { request, address, pane, what } of outbox.items().filter(isOpen)) {
        if (outbox.isLoose(request) !== loose) continue;
        // that box cannot have files: they wait in the one of these screens, and their names say so there. A long paste is text again, where that box takes it
        const box = `${address}|${pane}`, files = what.kind === "message" ? what.files.map(({ file }) => file) : [], draft = asDraft({ text: what.text ?? "", files: what.kind === "message" ? what.files : [] }), words = await inWords(draft);
        await outbox.take(request, () => {
          if (over) return false;
          const fits = drafts.of(box).text.length + words.length < MOST, text = fits ? words : [withNames(draft.text, draft.pictures), ...draft.files.map(({ name }) => `[${name}]`)].filter(Boolean).join("\n\n");
          if (text) drafts.add(box, { text, files: fits ? files.filter(({ name }) => !PASTED.test(name)) : files });
          return true;
        });
      }
      return true;
    };
    // what only this page has would go with it
    await give(true);
    // what a silent store does not give back stays kept there, and goes once these screens are back. One that is known to be late already gets no more time
    await inTime(give(false));
    over = true;
    // the files, which are nowhere else now
    await soon(drafts.saved(), 2 * STORE_MS, "store");
  };
  // one window does it for all: two would write over each other in the box of one pane
  await ("locks" in navigator ? navigator.locks.request("ovis-leave", hand) : hand());
  toEarlier();
  return true;
}

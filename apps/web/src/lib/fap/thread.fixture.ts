import { act, createElement, useEffect } from "react";
import { openPage, type Page } from "../page.fixture.ts";
import type { fakeSocket } from "./socket.fixture.ts";

export const THREAD_HELLO = {
  link: 1, wire: 1, access: "operate", preset_ceiling: "auto", vocabularies: [1, 2],
  ops: ["thread_send", "thread_interrupt", "thread_set_model", "thread_set_reasoning", "request_answer", "entity_cancel"],
};

export async function replyNext(fake: ReturnType<typeof fakeSocket>, result: unknown) {
  const request = await fake.next();
  await act(async () => fake.reply(request["id"], result));
}

/** Mount one hook per page. Wait for committed updates through the effect. */
export function hookPage<Options, State>(useHook: (options: Options) => State) {
  let page: Page | undefined;
  async function closePage() {
    await page?.close();
    page = undefined;
  }
  async function mountHook(options: Options) {
    const mounted = openPage("https://ovis.test/");
    page = mounted;
    let current: State;
    const listeners = new Set<(value: State) => void>();
    function Harness({ options }: { options: Options }) {
      current = useHook(options);
      useEffect(() => { for (const listener of listeners) listener(current); });
      return null;
    }
    await mounted.render(createElement(Harness, { options }));
    function waitForState(predicate: (value: State) => boolean, label: string, timeoutMs = 5_000): Promise<State> {
      if (predicate(current)) return Promise.resolve(current);
      return new Promise<State>((resolve, reject) => {
        const onUpdate = (value: State) => {
          if (!predicate(value)) return;
          clearTimeout(timer);
          listeners.delete(onUpdate);
          resolve(value);
        };
        const timer = setTimeout(() => {
          listeners.delete(onUpdate);
          reject(new Error(`Timed out waiting for ${label}`));
        }, timeoutMs);
        listeners.add(onUpdate);
      });
    }
    return { latest: () => current, unmount: () => mounted.render(null), waitForState };
  }
  return { mountHook, closePage };
}

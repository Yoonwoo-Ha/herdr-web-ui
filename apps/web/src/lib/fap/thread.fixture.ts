import { expect } from "bun:test";
import { act, createElement, useEffect } from "react";
import { openPage, type Page } from "../page.fixture.ts";
import type { fakeSocket } from "./socket.fixture.ts";

export const THREAD_HELLO = {
  link: 1, wire: 1, access: "operate", preset_ceiling: "auto", vocabularies: [1, 2],
  ops: ["thread_send", "thread_interrupt", "thread_set_model", "thread_set_reasoning", "request_answer", "entity_cancel"],
};

type Socket = ReturnType<typeof fakeSocket>;
export const DIRECTORY_HELLO = { ...THREAD_HELLO, ops: ["thread_list", "thread_create", "harnesses"] };

/** The directory requests race each other. Reply by operation, preserving the host's actual scope. */
export async function directoryRequests(fake: Socket, hello = DIRECTORY_HELLO) {
  await replyNext(fake, hello);
  const calls = [await fake.next(), await fake.next()];
  function request(op: string) {
    const frame = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === op);
    expect(frame).toMatchObject({ method: "call", jsonrpc: "2.0", id: expect.any(Number) });
    return frame!["id"];
  }
  const list = request("thread_list");
  const catalog = request("harnesses");
  const params = hello.access === "operate" ? { all_scope: true } : {};
  expect(calls).toContainEqual({ method: "call", jsonrpc: "2.0", id: list, params: { op: "thread_list", params } });
  return (harnesses: unknown[], threads: unknown[] = []) => act(async () => {
    fake.reply(list, { kind: "ok", threads });
    fake.reply(catalog, { kind: "ok", harnesses });
  });
}

/** Consume the complete handshake, including the initial credit, before replying or pushing a turn. */
export async function subscribeThread(fake: Socket, thread: string, hello = THREAD_HELLO) {
  const greeting = await fake.next();
  expect(greeting["method"]).toBe("hello");
  await act(async () => fake.reply(greeting["id"], hello));
  const sub = await fake.next();
  expect(sub).toMatchObject({ method: "subscribe", params: { thread, replay: true, vocabulary: 2 } });
  const id = sub["id"] as number;
  expect(await fake.next()).toMatchObject({ method: "credit", params: { sub: id } });
  return id;
}

export async function connectThread(fake: Socket, thread: string, hello = THREAD_HELLO) {
  const sub = await subscribeThread(fake, thread, hello);
  await act(async () => fake.reply(sub, { sub }));
  return sub;
}

export function threadEvent(seq: number, second = seq) {
  return { v: 2 as const, seq, turn_id: "t1", at: `2026-12-11T00:00:${String(second).padStart(2, "0")}Z` };
}

export function waitForDom<T>(page: Page, check: () => T | null | undefined, label: string, timeoutMs = 5_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const observer = new page.window.MutationObserver(checkNow);
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`Timed out waiting for ${label}`));
    }, timeoutMs);
    function checkNow() {
      const found = check();
      if (found === null || found === undefined) return;
      clearTimeout(timer);
      observer.disconnect();
      resolve(found);
    }
    observer.observe(page.window.document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    checkNow();
  });
}

export async function replyNext(fake: Socket, result: unknown) {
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

import { afterEach, beforeEach, describe, expect, it, jest, setSystemTime } from "bun:test";
import { act, createElement, useLayoutEffect } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { MyPc } from "../lib/account/myPcs.ts";
import { translate } from "../lib/i18n.ts";
import type { RelayShellState } from "../lib/relay/shellState.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { AddPcSheet, addPcPhase, addPcSteps, type AddPcSheetProps } from "./AddPcSheet.tsx";
import { RelayPairingPrompt } from "./RelayPairingPrompt.tsx";
import { relayFailureDetail, relayFailureText } from "./relayFailureText.ts";

const SERVER_ID = "b".repeat(32);
const pcOf = (over: Partial<MyPc> = {}): MyPc => ({ server_id: SERVER_ID, name: "desk2", offline: false, outdated: false, last_seen_at: null, added_at: new Date().toISOString(), listed: true, paired: false, linked: false, join: { server_public_key: "k", relay: "wss://relay.example" }, ...over });
const LIST: RelayShellState = { kind: "list", devices: [], account: { kind: "signed-in", provider: "github", error: null, pcs: [] } };

describe("the Add-a-PC sheet", () => {
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  let page: Page;
  let opener: HTMLButtonElement;
  let restored: number;
  let calls: { joins: unknown[][]; matches: unknown[][]; cancels: number; closes: number; pairs: number; retries: number; opens: number };

  beforeEach(() => {
    calls = { joins: [], matches: [], cancels: 0, closes: 0, pairs: 0, retries: 0, opens: 0 };
    page = openPage("https://app.ovis.example/");
    for (const [key, value] of Object.entries({ HTMLElement: page.window.HTMLElement, Event: page.window.Event, localStorage: page.window.localStorage, sessionStorage: page.window.sessionStorage, matchMedia: page.window.matchMedia.bind(page.window) })) {
      descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    Object.assign(page.window, { setTimeout, clearTimeout });
    Object.defineProperty(page.window, "innerWidth", { configurable: true, value: 1280 });
    Object.defineProperty(page.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
    opener = document.createElement("button");
    document.body.prepend(opener);
    opener.focus();
    restored = 0;
    opener.addEventListener("focus", () => { restored++; });
  });

  afterEach(async () => {
    jest.useRealTimers();
    await page.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
  });

  const props = (mode: AddPcSheetProps["mode"], pc: MyPc, state: RelayShellState): AddPcSheetProps => ({
    mode, pc, state,
    onJoin: (...args) => { calls.joins.push(args); },
    onPair: () => { calls.pairs += 1; },
    onMatch: (...args) => { calls.matches.push(args); },
    onRetry: () => { calls.retries += 1; },
    onOpenPc: () => { calls.opens += 1; },
    onCancel: () => { calls.cancels += 1; },
    onClose: () => { calls.closes += 1; },
  });
  const view = (shown: AddPcSheetProps) => createElement(SettingsProvider, { children: createElement(AddPcSheet, shown) });
  const mount = (shown: AddPcSheetProps) => page.render(view(shown));
  const update = mount;
  const text = (node: Element): string => node.textContent ?? "";
  const elements = <E extends HTMLElement = HTMLElement>(selector: string): E[] =>
    [...document.body.querySelectorAll<E>(selector)].filter((node) => !node.isSameNode(opener));
  const one = <E extends HTMLElement = HTMLElement>(selector: string): E => {
    const [element, ...others] = elements<E>(selector);
    if (!element || others.length) throw new Error(`Expected one element matching ${selector}`);
    return element;
  };
  const all = () => page.window.document.body.textContent;
  const click = async (label: string) => {
    const found = elements<HTMLButtonElement>("button").filter((instance) => text(instance) === label);
    expect(found.map(text)).toEqual([label]);
    await act(async () => { found[0]!.click(); });
  };
  const steps = () => elements("li").map((instance) => instance.getAttribute("data-step")), digitField = () => elements<HTMLInputElement>('input[name="digits"]');
  const escape = async () => {
    let reachedWindow = false;
    const onWindow = () => { reachedWindow = true; };
    page.window.addEventListener("keydown", onWindow);
    try {
      const event = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      await act(async () => { (document.activeElement ?? document.body).dispatchEvent(event); });
      return event.defaultPrevented || !reachedWindow;
    } finally {
      page.window.removeEventListener("keydown", onWindow);
    }
  };

  it("marks the steps done in order, keeps join start idle until asked, and marks all four done on ready", () => {
    expect(addPcSteps("new", "start", null)).toEqual(["done", "running", "todo", "todo"]);
    expect(addPcSteps("new", "compare", null)).toEqual(["done", "running", "todo", "todo"]);
    expect(addPcSteps("new", "approving", null)).toEqual(["done", "done", "running", "todo"]);
    expect(addPcSteps("new", "failed", "new-devices-refused")).toEqual(addPcSteps("new", "failed", "pair-declined"));
    expect(addPcSteps("join", "failed", "new-devices-refused")).toEqual(addPcSteps("join", "failed", "pair-declined"));
    expect(addPcSteps("new", "ready", null)).toEqual(["done", "done", "done", "done"]);
    expect(addPcSteps("join", "start", null)).toEqual(["current", "todo", "todo", "todo"]);
    expect(addPcSteps("join", "connecting", null)).toEqual(["running", "todo", "todo", "todo"]);
    expect(addPcSteps("join", "compare", null)).toEqual(["done", "running", "todo", "todo"]);
    expect(addPcSteps("join", "ready", null)).toEqual(["done", "done", "done", "done"]);
    expect(addPcSteps("join", "failed", "pc-offline")).toEqual(["failed", "todo", "todo", "todo"]);
    expect(addPcSteps("join", "failed", "pair-declined")).toEqual(["done", "done", "failed", "todo"]);
  });

  it("shows a join a PC's own page offers as one press, then the number alone: no steps, no choices, Cancel the one button, the other way folded away", async () => {
    const offer = { v: 1 as const, server_id: SERVER_ID, server_public_key: "k", relay: "wss://relay.example", name: "desk2" };
    await mount(props("join", pcOf(), { kind: "confirm", offer, account: "listed", alone: true }));
    expect(one('[role="dialog"]').getAttribute("data-add-pc-phase")).toBe("confirm");
    expect(steps()).toEqual([]);
    expect(elements("button").map(text).sort()).toEqual(["Ask to join", "Cancel"]);
    await click("Ask to join");
    expect(calls.pairs).toBe(1);
    await update(props("join", pcOf(), { kind: "compare", name: "desk2", digits: "123456", confirmed: true, challenge: 1, alone: true }));
    const dialog = one('[role="dialog"]');
    expect(dialog.getAttribute("data-add-pc-phase")).toBe("compare");
    expect(text(one('.modal-title'))).toBe(translate("en", "Approve it on {name}", { name: "desk2" }));
    expect(text(one('.relay-shell-digits'))).toBe("123 456");
    expect(steps()).toEqual([]);
    expect(elements('.add-pc-bars')).toEqual([]);
    expect(elements("button").map(text)).toEqual(["Cancel"]);
    expect(elements<HTMLDetailsElement>("details").map((instance) => instance.open)).toEqual([false]);
    await click("Cancel");
    expect([calls.cancels, calls.closes, calls.matches]).toEqual([1, 1, []]);
  });

  it("keeps a join into the account's list on that sheet until this device's person presses The numbers match, then the number alone", async () => {
    for (const approveOn of [undefined, "mac"] as const) {
      const state = { kind: "compare", name: "desk2", digits: "123456", challenge: 1, alone: true, ...(approveOn === undefined ? {} : { approveOn }) } as const;
      await mount(props("join", pcOf(), { ...state, confirmed: false }));
      expect(one('[role="dialog"]').getAttribute("data-add-pc-phase")).toBe("compare");
      expect(text(one('.relay-shell-digits'))).toBe("123 456");
      expect(elements('p.relay-shell-copy').map(text)).toEqual([translate("en", "Check that this number matches where you approve, then approve.")]);
      expect(elements("button").map(text)).toEqual(["Cancel", "The numbers match"]);
      await click("The numbers match");
      expect(calls.matches).toEqual([[]]);
      await update(props("join", pcOf(), { ...state, confirmed: true }));
      expect(elements("button").map(text)).toEqual(["Cancel"]);
      await page.render(null);
      calls.matches = [];
    }
  });

  it("tells the first phone of a PC with no member to press Approve on that PC, named by its system, in one line under the number", async () => {
    const lines = { mac: "Press [Approve] on your Mac", windows: "Press [Approve] on your PC", linux: "Press [Approve] on your Linux PC", pc: "Press [Approve] on your PC" } as const;
    for (const [approveOn, key] of Object.entries(lines) as [keyof typeof lines, string][]) {
      await mount(props("join", pcOf(), { kind: "compare", name: "desk2", digits: "123456", confirmed: true, challenge: 1, alone: true, approveOn }));
      expect(text(one('.relay-shell-digits'))).toBe("123 456");
      expect(elements('p.relay-shell-copy').map(text)).toEqual([translate("en", key)]);
      // no other way to point at: nobody else can approve it
      expect(elements("details")).toHaveLength(0);
      await page.render(null);
    }
    // the sheet a list or a typed Add opens waits on the same line, with the number to compare beside it
    await mount(props("new", pcOf(), { kind: "compare", name: "desk2", digits: "123456", confirmed: true, challenge: 1, approveOn: "mac" }));
    expect(one('[role="dialog"]').getAttribute("data-add-pc-phase")).toBe("approving");
    expect(text(one('.relay-shell-digits'))).toBe("123 456");
    expect(all()).toContain(translate("en", lines.mac));
    expect(all()).not.toContain(translate("en", "Approve this device on {name} within 90 seconds to finish.", { name: "desk2" }));
  });

  it("walks a new PC through the typed join: Step n of 4, visible label, footer actions, 90-second wait, wrong-number retry, and Ready", async () => {
    const pc = pcOf();
    await mount(props("new", pc, LIST));
    expect(one('[role="dialog"]').getAttribute("aria-modal")).toBe("true");
    expect(all()).toContain("Add desk2 to your account");
    // the step's number is the thin bars' own, for a screen reader, never a line on the sheet
    expect((elements('div[role="progressbar"]').map((n) => [Number(n.getAttribute("aria-valuenow")), n.getAttribute("aria-valuetext")]))).toEqual([[2, "Step 2 of 4"]]);
    expect(all()).not.toContain("Step 2 of 4");
    expect(steps()).toEqual(["done", "running", "todo", "todo"]);
    await click("Add this PC");
    expect(calls.joins).toEqual([[pc, { typed: true }]]);
    await update(props("new", pc, { kind: "connecting", name: "desk2" }));
    const waitStatus = one('[role="status"]');
    expect(waitStatus.querySelectorAll('[class="visually-hidden"]')).toHaveLength(0);
    expect(text(waitStatus)).toContain("desk2");
    await update(props("new", pc, { kind: "compare", name: "desk2", digits: "123456", confirmed: false, typed: true, challenge: 1 }));
    expect(elements("h1")).toHaveLength(0);
    expect(digitField()).toHaveLength(1);
    expect(String(digitField()[0]!.className)).toContain("input");
    expect(elements("label")).toHaveLength(1);
    const footer = one("footer");
    expect([...footer.querySelectorAll("button")].map(text)).toEqual(["Cancel", "Add this PC"]);
    expect(all()).not.toContain("123 456");
    expect(steps()).toEqual(["done", "running", "todo", "todo"]);
    const form = one<HTMLFormElement>("form");
    const mockField = one<HTMLInputElement>('input[name="digits"]');
    await page.type(mockField, "123 456");
    await act(async () => { Reflect.apply(form.dispatchEvent, form, [new page.window.Event("submit", { bubbles: true, cancelable: true })]); });
    expect(calls.matches).toEqual([["123456"]]);
    expect(mockField.value).toBe("123 456");
    const submitBtn = footer.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submitBtn.disabled).toBe(true);
    await act(async () => { Reflect.apply(form.dispatchEvent, form, [new page.window.Event("submit", { bubbles: true, cancelable: true })]); });
    expect(calls.matches).toHaveLength(1);
    await update(props("new", pc, { kind: "compare", name: "desk2", digits: "123456", confirmed: true, challenge: 1 }));
    expect(steps()).toEqual(["done", "done", "running", "todo"]);
    expect(all()).toContain("90");
    expect([...one("footer").querySelectorAll("button")].map(text)).toEqual(["Cancel"]);
    await update(props("new", pc, { kind: "ready", name: "desk2", server_id: SERVER_ID }));
    expect(addPcPhase(pc, { kind: "ready", name: "desk2", server_id: SERVER_ID })).toBe("ready");
    expect(steps()).toEqual(["done", "done", "done", "done"]);
    expect((elements('div[role="progressbar"]').map((n) => [Number(n.getAttribute("aria-valuenow")), n.getAttribute("aria-valuetext")]))).toEqual([[4, "Step 4 of 4"]]);
    await click("Open PC");
    expect(calls.opens).toBe(1);
  });

  it.each(["pending", "complete", "failed"] as const)("keeps Open PC available and reports %s account enrollment truthfully", async (enrollment) => {
    await mount(props("new", pcOf(), { kind: "ready", name: "desk2", server_id: SERVER_ID, enrollment }));
    expect(all()).toContain("desk2 is ready to open on this device.");
    expect(all().includes("In your account")).toBe(enrollment === "complete");
    expect(all().includes("Adding it to your account. Keep this open until it is done.")).toBe(enrollment === "pending");
    expect(all().includes("Account setup is incomplete.")).toBe(enrollment === "failed");
    if (enrollment === "failed") { await click("Try again"); expect(calls.retries).toBe(1); }
    await click("Open PC");
    expect(calls.opens).toBe(1);
  });

  it("closes Ready once without cancelling account work", async () => {
    await mount(props("new", pcOf(), { kind: "ready", name: "desk2", server_id: SERVER_ID, enrollment: "pending" }));
    await escape();
    expect(calls).toMatchObject({ closes: 1, cancels: 0 });
  });

  // an account sign-in has no number to compare: its wait for the PC's read, and its end, say only that. The clock is
  // fixed, so the seconds left are the 65 the state says, however long the table waits before its test runs.
  const SIGN_IN_NOW = Date.UTC(2026, 0, 1);
  it.each([
    ["waits for the PC to read this device's sign-in", { kind: "connecting", name: "desk2", waiting: true, unseenRetryAt: SIGN_IN_NOW + 65_000 }, "desk2 may not have seen your sign-in yet. Trying again in 65 s.", []],
    ["ends on the PC not having added this device", { kind: "failed", failure: "not-added-yet", name: "desk2", detail: null, server_id: SERVER_ID }, "desk2 has not added this device yet", ["Close", "Try again"]],
  ] as const)("an account sign-in that %s shows that line alone, with no number to compare and no pairing steps", async (_case, state, line, buttons) => {
    setSystemTime(SIGN_IN_NOW);
    try {
      await mount(props("join", pcOf(), { ...state, accountSignIn: true }));
      expect(all()).toContain(line);
      expect({
        sub: elements(".add-pc-sub").map(text), steps: elements(".add-pc-steps li").length, digits: elements(".relay-shell-digits").length,
        compare: all()?.includes("Compare with the number on desk2"), buttons: elements("button").map(text),
      }).toEqual({ sub: [], steps: 0, digits: 0, compare: false, buttons: buttons.length === 0 ? ["Cancel"] : [...buttons] });
    } finally {
      setSystemTime();
    }
  });

  it("walks a local pairing with digits, PC approval, and refusal", async () => {
    const unrelated = pcOf({ server_id: "a".repeat(32), name: "Work MacBook", paired: true });
    const pc = pcOf({ added_at: new Date(Date.now() - 15 * 60_000).toISOString() });
    const stateWithPcs: RelayShellState = { kind: "list", devices: [], account: { kind: "signed-in", provider: "github", error: null, pcs: [unrelated, pc] } };
    await mount(props("join", pc, stateWithPcs));
    const sub = () => text(one('.add-pc-sub'));
    expect(text(one('.modal-title'))).toBe(translate("en", "Add this device to {name}", { name: "desk2" }));
    expect(sub()).toBe("Compare with the number on desk2, then approve on that PC.");
    expect(all()).not.toContain("Add window closed");
    expect(all()).toContain("Compare with the number on desk2");
    expect(all()).not.toContain("Work MacBook");
    expect(steps()).toEqual(["current", "todo", "todo", "todo"]);
    await click("Ask to join");
    expect(calls.joins).toEqual([[pc]]);
    await update(props("join", pc, { kind: "compare", name: "desk2", digits: "123456", confirmed: false }));
    expect(text(one('.modal-title'))).toBe(translate("en", "Add this device to {name}", { name: "desk2" }));
    expect(sub()).toBe("Compare with the number on desk2, then approve on that PC.");
    expect(sub()).not.toContain("Work MacBook");
    expect(all()).toContain("Check that this number matches where you approve, then approve.");
    expect(all()).not.toContain("Type the number");
    const digits = one('.relay-shell-digits');
    expect(text(digits)).toBe("123 456");
    expect(digits.getAttribute("aria-label")).toBe("1 2 3 4 5 6");
    expect(digitField()).toHaveLength(0);
    expect(steps()).toEqual(["done", "running", "todo", "todo"]);
    await click("The numbers match");
    expect(calls.matches).toEqual([[]]);
    await update(props("join", pc, { kind: "compare", name: "desk2", digits: "123456", confirmed: true }));
    expect(steps()).toEqual(["done", "done", "running", "todo"]);
    expect(all()).toContain("Approve this device on desk2 within 90 seconds to finish.");
    expect(all()).toContain("The PC decides who gets in, not the account");
    await update(props("join", pc, { kind: "failed", failure: "pair-declined", name: "desk2", detail: null }));
    expect(steps()).toEqual(["done", "done", "failed", "todo"]);
    expect(all()).not.toContain("Work MacBook");
    expect(text(one('.add-pc-problem'))).toBe("desk2 did not approve this device");
    expect(all()).toContain("Try again and press Approve on desk2.");
    expect(all()).not.toContain("Open the link again");
    expect(elements("button").map(text)).toEqual(["Close", "Try again"]);
    await click("Try again");
    await click("Close");
    expect(calls).toMatchObject({ closes: 1, cancels: 0, retries: 1 });
  });

  it("says what stopped a new PC or a join and what to press, with Try again, instead of an add window no one can reopen from here", async () => {
    const buttons = () => elements("button").map(text);
    const problem = () => text(one('.add-pc-problem'));
    const expired = pcOf({ added_at: new Date(Date.now() - 15 * 60_000).toISOString() });
    await mount(props("new", pcOf(), { kind: "failed", failure: "pair-unavailable", name: "desk2", detail: null, server_id: SERVER_ID }));
    expect(problem()).toBe("desk2 is no longer waiting to be added");
    expect(all()).toContain("On desk2, open Settings → PCs & devices and keep that screen open (choose Keep waiting or Add this PC to my account if it shows one), then try again here. If it still refuses, wait a few minutes: it pauses after too many tries.");
    expect(all()).not.toContain("Copy a new link");
    expect(buttons()).toEqual(["Close", "Try again"]);
    await click("Try again");
    expect(calls.retries).toBe(1);
    // the same words whatever the row's age: a new PC has no member to ask
    await update(props("new", expired, { kind: "failed", failure: "pair-unavailable", name: "desk2", detail: null, server_id: SERVER_ID }));
    expect(problem()).toBe("desk2 is no longer waiting to be added");
    expect(all()).not.toContain("account member");
    // a new PC that declined, or was not approved in time, is approved on the PC itself
    await update(props("new", pcOf(), { kind: "failed", failure: "pair-declined", name: "desk2", detail: null, server_id: SERVER_ID }));
    expect(problem()).toBe("desk2 did not approve this device");
    expect(all()).toContain("It was declined, or not approved within 90 seconds. Try again and press Approve on desk2.");
    expect(all()).not.toContain("Open the link again");
    expect(buttons()).toEqual(["Close", "Try again"]);
    // a join the PC refused before any digits: it has not learned this device yet, or it is paused (nobody connected is a timeout, not this)
    await update(props("join", expired, { kind: "failed", failure: "pair-unavailable", name: "desk2", detail: null, server_id: SERVER_ID }));
    expect(problem()).toBe("desk2 cannot take this device yet");
    expect(all()).toContain("Show a new QR code on desk2 and scan it.");
    expect(all()).not.toContain("Copy a new link");
    expect(buttons()).toEqual(["Close", "Try again"]);
    await update(props("join", expired, { kind: "failed", failure: "pair-declined", name: "desk2", detail: null, server_id: SERVER_ID }));
    expect(problem()).toBe("desk2 did not approve this device");
    expect(buttons()).toEqual(["Close", "Try again"]);
    const { onRetry: _onRetry, ...noRetry } = props("new", pcOf(), { kind: "failed", failure: "pair-unavailable", name: "desk2", detail: null, server_id: SERVER_ID });
    await update(noRetry);
    expect(buttons()).toEqual(["Close"]);
  });

  it("keeps a connection failure's own diagnosis after a new PC's Add window has closed, and the same subtitle before and after it", async () => {
    const expired = pcOf({ added_at: new Date(Date.now() - 15 * 60_000).toISOString() });
    await mount(props("new", expired, { kind: "failed", failure: "pc-offline", name: "desk2", detail: null, server_id: SERVER_ID }));
    expect(all()).toContain("Off");
    expect(all()).not.toContain("Add window closed");
    await update(props("new", expired, { kind: "failed", failure: "relay-unreachable", name: "desk2", detail: null, server_id: SERVER_ID }));
    expect(all()).toContain("Could not reach this machine");
    expect(all()).not.toContain("Add window closed");
    expect(all()).toContain("This device could not reach the relay. Check this device's network.");
    // the relay's refusal of a new device is the account's limit, not the window or the flow: both flows say what the link says, with Try again
    for (const flow of ["new", "join"] as const) {
      const plain = relayFailureText((key) => key, "new-devices-refused", "desk2", null);
      expect(relayFailureText((key) => key, "new-devices-refused", "desk2", null, flow)).toEqual(plain);
      await update(props(flow, expired, { kind: "failed", failure: "new-devices-refused", name: "desk2", detail: null, server_id: SERVER_ID }));
      expect(text(one('.add-pc-problem'))).toBe("desk2 cannot add new devices right now");
      expect(all()).toContain("Devices already added still connect.");
      expect(all()).not.toContain("Add window closed");
      expect(elements("button").map(text)).toContain("Try again");
    }
    await update(props("join", expired, { kind: "failed", failure: "pc-offline", name: "desk2", detail: null, server_id: SERVER_ID }));
    expect(all()).toContain("Off");
    expect(all()).toContain("Could not connect to desk2 through the relay.");
    for (const pc of [pcOf(), expired]) {
      await update(props("new", pc, LIST));
      expect(text(one('.add-pc-sub'))).toBe("Type the number desk2 shows on its own screen, then approve there.");
      expect(elements('.relay-shell-copy')).toHaveLength(0);
    }
  });

  it("offers Try again on a wrong typed number to start a fresh handshake, and clears the field when the new challenge arrives", async () => {
    const pc = pcOf();
    await mount(props("new", pc, { kind: "compare", name: "desk2", digits: "", confirmed: false, typed: true, wrong: true, challenge: 1 }));
    expect(all()).toContain("That is not the number desk2 shows");
    expect(all()).not.toContain("Tap the PC again");
    expect(steps()).toEqual(["done", "running", "todo", "todo"]);
    const retryBtn = elements('button[data-action="retry"]');
    expect(retryBtn).toHaveLength(1);
    await click("Try again");
    expect(calls.retries).toBe(1);
    await update(props("new", pc, { kind: "compare", name: "desk2", digits: "654321", confirmed: false, typed: true, challenge: 2 }));
    expect(digitField()).toHaveLength(1);
    expect(all()).toContain("changed");
  });

  it("says why a join failed without raw close-code details, offers Try again where that can help, and never repeats the problem line in the subtitle across any sheet state", async () => {
    await mount(props("new", pcOf(), { kind: "failed", failure: "pc-offline", name: "desk2", detail: "The relay closed the connection (0)", server_id: SERVER_ID }));
    expect(one('[role="dialog"]').getAttribute("data-add-pc-phase")).toBe("failed");
    expect(all()).toContain("Off");
    expect(all()).toContain("Could not connect to desk2 through the relay.");
    expect(all()).not.toContain("The relay closed the connection (0)");
    expect(steps()).toEqual(["done", "failed", "todo", "todo"]);
    await click("Try again");
    expect(calls.retries).toBe(1);

    const normalize = (value: string): string => value.trim().replace(/[.。]+$/, "");
    const freshPc = pcOf({ added_at: new Date().toISOString() });
    const expiredPc = pcOf({ added_at: new Date(Date.now() - 15 * 60_000).toISOString() });
    const states: RelayShellState[] = [
      LIST,
      { kind: "confirm", offer: { v: 1, server_id: SERVER_ID, server_public_key: "k", relay: "wss://relay.example", name: "desk2" } },
      { kind: "connecting", name: "desk2" },
      { kind: "compare", name: "desk2", digits: "123456", confirmed: false, typed: true, challenge: 1 },
      { kind: "compare", name: "desk2", digits: "", confirmed: false, typed: true, wrong: true, challenge: 1 },
      { kind: "compare", name: "desk2", digits: "123456", confirmed: true, challenge: 1 },
      { kind: "ready", name: "desk2", server_id: SERVER_ID },
      { kind: "failed", failure: "pair-unavailable", name: "desk2", detail: null, server_id: SERVER_ID },
      { kind: "failed", failure: "pc-offline", name: "desk2", detail: null, server_id: SERVER_ID },
      { kind: "failed", failure: "pair-declined", name: "desk2", detail: null, server_id: SERVER_ID },
    ];
    for (const [mode, target] of [["new", freshPc], ["new", expiredPc], ["join", expiredPc]] as const) {
      for (const st of states) {
        await update(props(mode, target, st));
        const subText = text(one('.add-pc-sub'));
        for (const problem of elements('.add-pc-problem')) {
          expect(normalize(text(problem))).not.toBe(normalize(subText));
        }
      }
    }
  });

  it("closes on Escape, swipe-down, and scrim click, ending a comparison in progress, and gives the focus back to what opened it", async () => {
    await mount(props("new", pcOf(), LIST));
    expect(await escape()).toBe(true);
    expect(calls).toMatchObject({ closes: 1, cancels: 0 });
    await update(props("new", pcOf(), { kind: "compare", name: "desk2", digits: "123456", confirmed: false, typed: true }));
    await escape();
    expect(calls).toMatchObject({ closes: 2, cancels: 1 });
    const scrim = one(".modal-scrim");
    await act(async () => {
      scrim.dispatchEvent(new window.PointerEvent("pointerdown", { button: 0, pointerType: "mouse", bubbles: true, cancelable: true }));
      scrim.dispatchEvent(new window.MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
      scrim.dispatchEvent(new window.MouseEvent("click", { button: 0, bubbles: true, cancelable: true }));
    });
    expect(calls).toMatchObject({ closes: 3, cancels: 2 });
    expect(restored).toBe(0);
    await page.render(null);
    expect(restored).toBe(1);
  });

  it("gives the focus back to what opened it when the page behind turns interactive only after the sheet is gone", async () => {
    let inert = true;
    const focus = opener.focus.bind(opener);
    opener.focus = () => { if (!inert) focus(); };
    const Behind = ({ shown }: { shown: boolean }) => { useLayoutEffect(() => { inert = shown; }, [shown]); return null; };
    const screen = (shown: boolean) => createElement(SettingsProvider, { children: [shown && createElement(AddPcSheet, { key: "sheet", ...props("new", pcOf(), LIST) }), createElement(Behind, { key: "behind", shown })] });
    await page.render(screen(true));
    await act(async () => { opener.blur(); });
    await page.render(screen(false));
    expect(document.activeElement).toBe(opener);
  });


  it("offers pairing on the PC as the only primary action at the start", async () => {
    const pc = pcOf();
    const primary = () => elements('button[data-sheet-primary="true"]');
    await mount(props("join", pc, LIST));
    // the one primary asks to join through the account
    expect(primary()).toHaveLength(1);
    await act(async () => { primary()[0]!.click(); });
    expect(calls.joins).toEqual([[pc]]);
    // no way to the PC's QR code, and nothing after the footer
    expect(elements('button[data-action="pair-qr"]')).toHaveLength(0);
    const footer = one("footer");
    expect(footer.parentElement?.lastChild).toBe(footer);
  });


  it("places the primary action first in DOM order on phone sheets and second on desktop across sheet phases", async () => {
    const pc = pcOf();
    const footerLabels = () => [...one("footer").querySelectorAll("button")].map(text);
    await mount(props("new", pc, LIST));
    expect(footerLabels()).toEqual(["Cancel", "Add this PC"]);
    await page.render(null);

    const phoneMedia = (query: string) => ({ matches: query === "(max-width: 640px)", addEventListener() {}, removeEventListener() {} });
    (window as unknown as { matchMedia: typeof phoneMedia }).matchMedia = phoneMedia;
    jest.useFakeTimers();
    try {
      await mount(props("new", pc, LIST));
      expect(footerLabels()).toEqual(["Add this PC", "Cancel"]);
      await update(props("join", pc, LIST));
      expect(footerLabels()).toEqual(["Ask to join", "Cancel"]);
      await update(props("new", pc, { kind: "confirm", offer: { v: 1, server_id: SERVER_ID, server_public_key: "k", relay: "wss://relay.example", name: "desk2" } }));
      expect(footerLabels()).toEqual(["Pair", "Cancel"]);
      await update(props("new", pc, { kind: "compare", name: "desk2", digits: "123456", confirmed: false, typed: true, challenge: 1 }));
      expect(footerLabels()).toEqual(["Add this PC", "Cancel"]);
      await update(props("join", pc, { kind: "compare", name: "desk2", digits: "123456", confirmed: false }));
      expect(footerLabels()).toEqual(["The numbers match", "Cancel"]);
      await update(props("new", pc, { kind: "compare", name: "desk2", digits: "", confirmed: false, typed: true, wrong: true, challenge: 1 }));
      expect(footerLabels()).toEqual(["Try again", "Cancel"]);
      await update(props("new", pc, { kind: "ready", name: "desk2", server_id: SERVER_ID }));
      expect(footerLabels()).toEqual(["Open PC", "Cancel"]);
      await update(props("new", pc, { kind: "failed", failure: "pc-offline", name: "desk2", detail: null, server_id: SERVER_ID }));
      expect(footerLabels()).toEqual(["Try again", "Close"]);
      await page.render(null);
      await act(async () => { jest.runAllTimers(); });
    } finally {
      jest.useRealTimers();
    }
  });

  it("uses device terminology instead of hardcoding phone in relayFailureText and sets aria-busy on RelayPairingPrompt", async () => {
    const id = (s: string, vars?: Record<string, string | number>) => vars ? s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? "")) : s;
    expect(relayFailureText(id, "pair-declined", "desk2").title).toBe("desk2 did not approve this device");
    expect(relayFailureText(id, "pair-unavailable", "desk2").title).toBe("desk2 is not taking new devices right now");
    expect(relayFailureText(id, "pair-declined", "desk2").retry).toBe(true);
    expect(relayFailureText(id, "pair-unavailable", "desk2")).toMatchObject({ retry: false });
    expect(relayFailureText(id, "pair-unavailable", "desk2").copy).toContain("Copy a new link on the PC");
    for (const flow of ["new", "join"] as const) {
      expect(relayFailureText(id, "pair-unavailable", "desk2", null, flow).retry).toBe(true);
      expect(relayFailureText(id, "pair-declined", "desk2", null, flow).retry).toBe(true);
      for (const failure of ["not-added-yet", "pc-offline", "pc-unresponsive", "relay-unreachable", "needs-update", "revoked", "identity-changed", "code-expired", "bad-offer"] as const) {
        expect(relayFailureText(id, failure, "desk2", "x", flow)).toEqual(relayFailureText(id, failure, "desk2", "x"));
      }
    }
    expect(relayFailureText(id, "relay-unreachable", "desk2").copy).toBe("This device could not reach the relay. Check this device's network.");
    expect(relayFailureText(id, "revoked", "desk2").title).toBe("This device was removed from desk2");
    expect(relayFailureText(id, "pair-declined", "desk2", "The relay closed the connection (0)").detail).toBeNull();
    expect(relayFailureText(id, "pc-offline", "desk2", "relay closed 4404").detail).toBe("relay closed 4404");
    expect(relayFailureDetail("The relay closed the connection (1011)")).toBeNull();
    expect(relayFailureDetail("relay closed 4404")).toBe("relay closed 4404");

    await page.render(createElement(SettingsProvider, {
      children: createElement(RelayPairingPrompt, { pairings: [{ id: "p1", label: "Linux · Chrome", digits: "725403", expires_at: "" }] }),
    }));
    const buttons = elements("button");
    expect(buttons).toHaveLength(2);
    expect(buttons[0]!.getAttribute("aria-busy")).toBeNull();
    await page.render(null);
  });
});

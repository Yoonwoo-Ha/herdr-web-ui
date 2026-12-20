import { expect, test } from "bun:test";

import { isMouseReport, isTerminalReply, sightingFacts, typingGuards } from "./input-guard.ts";

test("a click or a wheel is told from typing, so a queued one keeps the attach input path", () => {
  expect(isMouseReport("\x1b[<0;5;3M")).toBe(true);
  expect(isMouseReport("\x1b[<0;5;3M\x1b[<0;5;3m")).toBe(true);
  expect(isMouseReport("\x1b[<65;120;40M")).toBe(true);
  // the default encoding: CSI M and three bytes, a byte may be any character
  expect(isMouseReport("\x1b[M #!")).toBe(true);
  expect(isMouseReport("\x1b[M\x60;;\x1b[M\x61;;")).toBe(true);
  for (const text of ["", "a", "\x1b[A", "\x1b[<0;5;3", "\x1b[<0;5;3Mx", "x\x1b[<0;5;3M", "\x1b[M #", "\x1b[1;5A"]) {
    expect(isMouseReport(text)).toBe(false);
  }
});

test("the terminal's own answers are told from typing, so queued ones go to the attach that asked (#2816)", () => {
  expect(isTerminalReply("\x1b[I")).toBe(true);
  expect(isTerminalReply("\x1b[O")).toBe(true);
  expect(isTerminalReply("\x1b]11;rgb:1818/1616/1313\x07")).toBe(true);
  expect(isTerminalReply("\x1b[6;17;8t")).toBe(true);
  expect(isTerminalReply("\x1b[I\x1b]10;rgb:d8d8/d0d0/c3c3\x1b\\\x1b]12;rgb:f0f0/a8a8/3030\x1b\\\x1b[?1;2c")).toBe(true);
  for (const text of ["", "I", "\x1b[A", "\x1b[1;2A", "\x1bOB", "\x1b]11;?\x1b\\", "\x1b[Ix", "x\x1b[I", "\x1b]13;rgb:0/0/0\x07", "\x1b]11;hello\rworld\x07"]) {
    expect(isTerminalReply(text)).toBe(false);
  }
});

type Attachment = { clients: Set<unknown>; ready: boolean; held?: boolean | undefined; process: object; kind: "pty" | "mirror"; cols: number };
function originalSameAttachment<Client, A extends { clients: { has(client: Client): boolean } }>(origin: A | undefined, current: A | undefined, client: Client): boolean {
  return origin ? current === origin && origin.clients.has(client) : current === undefined;
}

test("derives the facts and applies each input guard to every distinct attachment and claim transition", () => {
  let checked = 0;
  const states = [undefined, false, true];
  for (const seenOne of [false, true])
  for (const memberThen of seenOne ? [false, true] : [false])
  for (const now of seenOne ? ["none", "seen", "other"] as const : ["none", "other"] as const)
  // With no original attachment these properties change no input to the guard.
  for (const memberNow of seenOne ? [false, true] : [false])
  for (const replaced of seenOne ? [false, true] : [false])
  for (const ready of seenOne ? [false, true] : [false])
  for (const held of seenOne ? states : [undefined])
  for (const otherHeld of now === "other" ? states : [undefined])
  for (const otherMember of now === "other" ? [false, true] : [false])
  for (const claimThen of [undefined, {}])
  for (const claimNow of claimThen ? ["none", "same", "other"] as const : ["none", "other"] as const) {
    const client = {};
    const before = {};
    const seen: Attachment | undefined = seenOne ? { clients: new Set(memberThen ? [client] : []), ready: true, process: before, kind: "pty", cols: 80 } : undefined;
    const origin = seen?.clients.has(client) ? seen : undefined;
    const sighting = { attachment: seen, process: seen?.process, claim: claimThen, member: seen?.clients.has(client) === true };
    if (seen) {
      seen.clients = new Set(memberNow ? [client] : []);
      seen.ready = ready;
      seen.held = held;
      if (replaced) seen.process = {};
    }
    const other: Attachment = { clients: new Set(otherMember ? [client] : []), ready: true, held: otherHeld, process: {}, kind: "pty", cols: 80 };
    const current = now === "seen" ? seen : now === "other" ? other : undefined;
    const claimed = claimNow === "same" ? claimThen : claimNow === "other" ? {} : undefined;
    const facts = sightingFacts(sighting, { attachment: current, claim: claimed }, client);
    const expected = {
      attached: current !== undefined, origin: origin !== undefined, sameAttachment: current === seen,
      samePty: !seen || !replaced, sameClaim: claimed === claimThen, claimed: claimed !== undefined,
      member: memberNow, ready, held: held === true, currentHeld: current?.held === true,
      mirror: false, cols: seen?.cols,
    };
    const label = JSON.stringify({ seenOne, memberThen, now, memberNow, replaced, ready, held, otherHeld, otherMember, claimThen: !!claimThen, claimNow });
    expect(facts, label).toEqual(expected);

    // Independent checks on the original objects, including a replacement that kept the same client.
    const sameClaim = claimed === claimThen;
    const ownPty = !!origin && current === origin && origin.process === before && origin.clients.has(client);
    expect(typingGuards.herdrTyping(facts), label).toBe(sameClaim && originalSameAttachment(origin, current, client));
    expect(typingGuards.keys(facts), label).toBe(!current?.held && (!origin || (ownPty && origin.ready && sameClaim)));
    if (origin) {
      expect(typingGuards.queuedTyping(facts), label).toBe(ownPty && sameClaim && origin.ready && !origin.held);
      expect(typingGuards.mirrorSecret(facts), label).toBe(ownPty && sameClaim);
    }
    if (seen && !current?.held) {
      expect(typingGuards.pendingLease(facts), label).toBe(current === seen && seen.process === before
        && claimed !== undefined && seen.clients.has(client) && seen.ready);
    }
    checked++;
  }
  // 5 claim transitions for each of 7 unattached and 2 * 24 * 8 attached states.
  expect(checked).toBe(1_955);
});

test("a sighting with no attachment is no origin, and a mirrored one says so with its grid", () => {
  const none = sightingFacts({ attachment: undefined, process: undefined, claim: undefined, member: false }, { attachment: undefined, claim: undefined }, "a");
  expect(none).toMatchObject({ attached: false, origin: false, sameAttachment: true, member: false, ready: false, mirror: false, cols: undefined });
  expect(typingGuards.herdrTyping(none)).toBe(true);
  const mirror = { clients: new Set(["a"]), ready: true, process: {}, kind: "mirror" as const, cols: 120 };
  const seen = sightingFacts({ attachment: mirror, process: mirror.process, claim: undefined, member: true }, { attachment: mirror, claim: undefined }, "a");
  expect(seen).toMatchObject({ mirror: true, cols: 120 });
  mirror.cols = 90;
  expect(sightingFacts({ attachment: mirror, process: mirror.process, claim: undefined, member: true }, { attachment: mirror, claim: undefined }, "a").cols).toBe(90);
});

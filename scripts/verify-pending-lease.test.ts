import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fail, read, repo } from "./source-scan.ts";
import {
  CALLER_PATTERNS,
  computePendingLeasePins,
  diffPendingLeasePins,
  extractCodexWriteSlice,
  extractComposerLeaseSlice,
  extractConnectionsLeaseSlice,
  extractHerdrWriteSlice,
  extractInputGuardLeaseSlice,
  extractLeaseCallerSlice,
  extractPendingInputLeaseSlice,
  extractSkillAttachLeaseSlice,
  HERDR_WRITE_DECLS,
  PENDING_LEASE_PINS_PATH,
} from "./verify-pending-lease.ts";

/** What to do when the pin fails, whole: the one place the procedure is written, so it reaches whoever changed the code. */
const PROCEDURE = [
  "The pending-lease code that .claude/skills/verify-pending-lease/pins.json pins changed, in the slices listed below: a lease, typing-guard or attachment step, a connection's end, a first message's ask, a write to herdr or to Codex's server, or a caller of them (computePendingLeasePins in scripts/verify-pending-lease.ts). The TLA+ model .claude/skills/verify-pending-lease/PendingLease.tla describes that code, one action per stretch of code without an `await` on I/O, each naming its code; view.ts beside it gives each action its words for /statechart.",
  "1. If your change moved, added or removed a step, first change the actions of PendingLease.tla that stand for it. A new event that takes the pane or the right to type from a connection calls Lose, a new way to type a pending message goes through Write, and a new action of Next needs its case in view.ts (a test below checks that).",
  "2. Run TLC on PendingLease.cfg and on every broken-*.cfg, each with its own -metadir, in a copy of the folder outside the repository, as TLC writes beside the model (in a subshell so step 4 stays at the repository root):",
  "     mkdir -p ~/.cache/ovis-tmp && dir=$(mktemp -d ~/.cache/ovis-tmp/pending-lease.XXXXXX) && cp -r .claude/skills/verify-pending-lease/. \"$dir\"",
  "     (cd \"$dir\" && for cfg in PendingLease.cfg broken-*.cfg; do java -cp <path to tla2tools.jar> tlc2.TLC -workers 8 -config \"$cfg\" -metadir \"meta-${cfg%.cfg}\" PendingLease.tla > \"${cfg%.cfg}.log\" 2>&1; done)",
  "   The pstack /statechart skill installs Java and TLC where mise is on the PATH and, given a config and view.ts, tells the path of a break in words.",
  "3. It holds when \"$dir/PendingLease.log\" says \"Model checking completed. No error has been found.\" (its eight invariants and no deadlock, about 8.9 million distinct states) and each \"$dir\"/broken-*.log says \"Invariant <rule> is violated.\" for the one invariant its .cfg names. A break of PendingLease.cfg, or a broken-*.cfg that no longer breaks, is your change or a wrong model: .claude/skills/verify-pending-lease/README.md says how to tell them apart, what the model assumes and what it leaves out.",
  "4. Then record the pins and commit pins.json with your change: bun scripts/verify-pending-lease.ts --record. Never record only to make this test quiet.",
].join("\n");

describe("verify-pending-lease enforcement", () => {
  it("keeps the targeted pending-lease AST pins in sync with the TLA+ model", () => {
    const expected = JSON.parse(readFileSync(join(repo, PENDING_LEASE_PINS_PATH), "utf8")) as Record<string, string>;
    const actual = computePendingLeasePins();
    fail(diffPendingLeasePins(expected, actual), PROCEDURE);
  });

  it("ignores unrelated routes and comments while catching lease, guard and caller edits", () => {
    const guard = read("apps/host/terminal/input-guard.ts");
    expect(extractInputGuardLeaseSlice(guard.replace("TERMINAL_REPLIES =", "/* comment */ TERMINAL_REPLIES =")))
      .toBe(extractInputGuardLeaseSlice(guard));
    expect(extractInputGuardLeaseSlice(guard.replace("facts.claimed && facts.member && facts.ready", "facts.member && facts.ready")))
      .not.toBe(extractInputGuardLeaseSlice(guard));

    const pendingInput = read("apps/host/panes/pending-input.ts");
    expect(extractPendingInputLeaseSlice(`${pendingInput}\nexport const UNRELATED = true;\n`))
      .toBe(extractPendingInputLeaseSlice(pendingInput));
    expect(extractPendingInputLeaseSlice(pendingInput.replace("item.inFlight ? \"uncertain\" : \"held\"", "\"held\"")))
      .not.toBe(extractPendingInputLeaseSlice(pendingInput));
    // the queue giving out a message while a turn's end the agent tells is awaited
    expect(extractPendingInputLeaseSlice(pendingInput.replace("this.gates.has(paneId) || this.turns.has(paneId)\n", "this.gates.has(paneId)\n")))
      .not.toBe(extractPendingInputLeaseSlice(pendingInput));

    const connections = read("apps/host/core/connections.ts");
    expect(extractConnectionsLeaseSlice(connections.replace("const WATCHES = 64;", "const WATCHES = 128;")))
      .toBe(extractConnectionsLeaseSlice(connections));
    expect(extractConnectionsLeaseSlice(connections.replace("if (state.revoked) throw new HerdrError", "if (false) throw new HerdrError")))
      .not.toBe(extractConnectionsLeaseSlice(connections));

    const confirm = "const confirmed = confirm ? await confirm() : true;";
    const writeGuard = "if (!confirmed || (guard && !guard()))";
    const writeMutations: Record<string, ((code: string) => string)[]> = {
      "apps/host/herdr/legacy/socket.ts": [
        (code) => code.replace(writeGuard, "if (!confirmed)"),
        (code) => code.replace(writeGuard, "if (guard && !guard())"),
        (code) => code.replace(confirm, `const allowed = !guard || guard();\n${confirm}`).replace(writeGuard, "if (!confirmed || !allowed)"),
        (code) => code.replace(`${confirm}\n      if (settled) return;`, confirm),
        (code) => code.replace("if (writing || settled || socket === null", "if (settled || socket === null"),
      ],
      "apps/host/herdr/wire.ts": [(code) => code.replace("&& (!guard || guard())", "")],
      "apps/host/herdr/runtime-select.ts": [(code) => code.replace("socketCall(socketPath, id, method, params, timeoutMs, guard, confirm, connected, handOff)", "socketCall(socketPath, id, method, params, timeoutMs, undefined, confirm, connected, handOff)")],
      "apps/host/herdr/client.ts": ["text", "keys"].map((field) => (code: string) => code.replace(`{ pane_id: paneId, ${field} }, socketPath, undefined, guard, confirm, handOff)`,
        `{ pane_id: paneId, ${field} }, socketPath, undefined, undefined, confirm, handOff)`)),
      "apps/host/terminal/input-controller.ts": [
        (code) => code.replace("paneSendText(paneId, text, undefined, guardWrite(writer, options.guard),", "paneSendText(paneId, text, undefined, options.guard,"),
        (code) => code.replace("paneSendKeys(paneId, keys, undefined, guardWrite(writer, options.guard),", "paneSendKeys(paneId, keys, undefined, options.guard,"),
        (code) => code.replace("agentPrompt(paneId, text, undefined, syncGuard,", "agentPrompt(paneId, text, undefined, guard,"),
        (code) => code.replace("this.ledger.handOff(options.paneId, writer), guard)", "this.ledger.handOff(options.paneId, writer))"),
      ],
      "apps/host/terminal/input-ledger.ts": [
        (code) => code.replace("const pass = this.leases.enter(paneId, writer);", "const pass = this.leases.enter(paneId, typingOf(\"\"));"),
        (code) => code.replace("return decided(inputLedger.handOff(paneId, writer), decide, write);", "return decided(inputLedger.handOff(paneId, writer), () => undefined, write);"),
      ],
    };
    expect(Object.keys(writeMutations).sort()).toEqual(Object.keys(HERDR_WRITE_DECLS).sort());
    for (const [file, mutations] of Object.entries(writeMutations)) {
      const code = read(file);
      const slice = extractHerdrWriteSlice(file, code);
      for (const mutate of mutations) {
        const mutated = mutate(code);
        expect(mutated).not.toBe(code);
        expect(extractHerdrWriteSlice(file, mutated)).not.toBe(slice);
      }
    }

    // turn/start no longer asking its guard right before the request
    const codex = read("apps/host/approvals/codex.ts");
    const startTurn = codex.slice(codex.indexOf("  async startTurn("));
    const unasked = codex.replace(startTurn, startTurn.replace("    if (!mayWrite()) return \"unsent\";\n", ""));
    expect(unasked).not.toBe(codex);
    expect(extractCodexWriteSlice(unasked)).not.toBe(extractCodexWriteSlice(codex));

    const composer = read("apps/host/core/composer.ts");
    expect(extractComposerLeaseSlice(composer.replace("TYPED_LINE_MAX = 200", "TYPED_LINE_MAX = 250")))
      .toBe(extractComposerLeaseSlice(composer));
    const unguardedEsc = composer.replace('inputController.sendKeys(esc.writer, paneId, ["esc"], { guard: allowed, ',
      'inputController.sendKeys(esc.writer, paneId, ["esc"], { ');
    expect(unguardedEsc).not.toBe(composer);
    expect(extractComposerLeaseSlice(unguardedEsc)).not.toBe(extractComposerLeaseSlice(composer));

    const skillAttach = read("apps/host/agents/opencode/opencode-skill-attach.ts");
    expect(extractSkillAttachLeaseSlice(skillAttach.replace("if (!allowed()) throw new HerdrError", "if (false) throw new HerdrError")))
      .not.toBe(extractSkillAttachLeaseSlice(skillAttach));

    const pendingCaller = CALLER_PATTERNS.find((entry) => entry.file === "apps/host/core/pending.ts")!;
    const pendingCode = read("apps/host/core/pending.ts");
    // the queue typing a first message through a page that no longer has the pane attached MUST trip the lease pin
    const anyTypist = pendingCode.replace("typists(paneId).includes(requester)", "true");
    expect(anyTypist).not.toBe(pendingCode);
    expect(extractLeaseCallerSlice("apps/host/core/pending.ts", anyTypist, pendingCaller.pattern, pendingCaller.wholeDecls))
      .not.toBe(extractLeaseCallerSlice("apps/host/core/pending.ts", pendingCode, pendingCaller.pattern, pendingCaller.wholeDecls));
    const deliverySlice = (text: string) => extractLeaseCallerSlice(pendingCaller.file, text, pendingCaller.pattern, pendingCaller.wholeDecls);
    expect(deliverySlice(pendingCode.replace("!lease.accepted", "false"))).not.toBe(deliverySlice(pendingCode));
    expect(deliverySlice(pendingCode.replace("!grants.has(row.message.id)", "false"))).not.toBe(deliverySlice(pendingCode));
    // Unrelated statement inside pendingFrames.submit (pending-frames.ts) must NOT trip the lease pin.
    const FRAMES = "apps/host/core/pending-frames.ts";
    const framesCaller = CALLER_PATTERNS.find((entry) => entry.file === FRAMES)!;
    const framesCode = read(FRAMES);
    expect(extractLeaseCallerSlice(FRAMES, framesCode.replace("lease!.accepted = true", "lease!.accepted = false"), framesCaller.pattern, framesCaller.wholeDecls))
      .not.toBe(extractLeaseCallerSlice(FRAMES, framesCode, framesCaller.pattern, framesCaller.wholeDecls));
    const unrelated = framesCode.replace("confirmations.set(message.pane_id, refusal);", "confirmations.set(message.pane_id, { ...refusal });");
    expect(unrelated).not.toBe(framesCode);
    expect(extractLeaseCallerSlice(FRAMES, unrelated, framesCaller.pattern, framesCaller.wholeDecls))
      .toBe(extractLeaseCallerSlice(FRAMES, framesCode, framesCaller.pattern, framesCaller.wholeDecls));
    // dispatchPendingText, which types a pending message, lives in pending-dispatch.ts: its guards are pinned there
    const DISPATCH = "apps/host/core/pending-dispatch.ts";
    const dispatchCaller = CALLER_PATTERNS.find((entry) => entry.file === DISPATCH)!;
    const dispatchCode = read(DISPATCH);
    // Dropping allowed() from paneSendText or paneSendKeys MUST trip the lease pin.
    expect(extractLeaseCallerSlice(
      DISPATCH,
      dispatchCode.replace("() => allowed() && inTime() && (wrote = true)", "() => inTime() && (wrote = true)"),
      dispatchCaller.pattern,
      dispatchCaller.wholeDecls,
    )).not.toBe(extractLeaseCallerSlice(DISPATCH, dispatchCode, dispatchCaller.pattern, dispatchCaller.wholeDecls));
    expect(extractLeaseCallerSlice(
      DISPATCH,
      dispatchCode.replace("() => allowed() && !(refused = resumed())", "() => !(refused = resumed())"),
      dispatchCaller.pattern,
      dispatchCaller.wholeDecls,
    )).not.toBe(extractLeaseCallerSlice(DISPATCH, dispatchCode, dispatchCaller.pattern, dispatchCaller.wholeDecls));
    // the typing guard answering yes when its check throws, and the refusal that holds the pane never holding it
    const allowedBody = dispatchCode.slice(dispatchCode.indexOf("      const allowed = (): boolean => {"));
    const lenient = dispatchCode.replace(allowedBody, allowedBody.replace(/return false;/u, "return true;"));
    expect(lenient).not.toBe(dispatchCode);
    const neverHolds = dispatchCode.replace("const unannounced = !wrote && error instanceof CodexOwnScreenRefusal;", "const unannounced = false;");
    expect(neverHolds).not.toBe(dispatchCode);
    for (const mutated of [lenient, neverHolds]) {
      expect(extractLeaseCallerSlice(DISPATCH, mutated, dispatchCaller.pattern, dispatchCaller.wholeDecls))
        .not.toBe(extractLeaseCallerSlice(DISPATCH, dispatchCode, dispatchCaller.pattern, dispatchCaller.wholeDecls));
    }
    // the queue no longer going behind the turn Codex's server took a message as, or behind one it says runs
    for (const taken of ["          behindCodexTurn(paneId, viaData.over);\n          noteSubmitted(", "          behindCodexTurn(paneId, viaData.over);\n          throw new HerdrError(\"pending_wait\""]) {
      const unawaited = dispatchCode.replace(taken, taken.slice(taken.indexOf("\n") + 1));
      expect(unawaited).not.toBe(dispatchCode);
      expect(extractLeaseCallerSlice(DISPATCH, unawaited, dispatchCaller.pattern, dispatchCaller.wholeDecls))
        .not.toBe(extractLeaseCallerSlice(DISPATCH, dispatchCode, dispatchCaller.pattern, dispatchCaller.wholeDecls));
    }
    // the factory returning a wrapper in place of dispatchPendingText, one that drops its committing argument
    const wrapped = dispatchCode.replace("  return dispatchPendingText;\n}", "  return (...args: Parameters<typeof dispatchPendingText>) => dispatchPendingText(args[0], args[1], args[2], args[3], args[4], args[5], args[6], undefined, ...args.slice(8) as []);\n}");
    expect(wrapped).not.toBe(dispatchCode);
    expect(extractLeaseCallerSlice(DISPATCH, wrapped, dispatchCaller.pattern, dispatchCaller.wholeDecls))
      .not.toBe(extractLeaseCallerSlice(DISPATCH, dispatchCode, dispatchCaller.pattern, dispatchCaller.wholeDecls));
    // the delivery handing dispatchPendingText another function as behindCodexTurn, while both files' calls stay as they are
    const swapped = pendingCode.replace(/(createPendingTextDispatch\(\{[^}]*?)\bbehindCodexTurn, /, "$1behindCodexTurn: () => {}, ");
    expect(swapped).not.toBe(pendingCode);
    expect(extractLeaseCallerSlice("apps/host/core/pending.ts", swapped, pendingCaller.pattern, pendingCaller.wholeDecls))
      .not.toBe(extractLeaseCallerSlice("apps/host/core/pending.ts", pendingCode, pendingCaller.pattern, pendingCaller.wholeDecls));
    // the factory returning frames whose submit does nothing, in place of pendingFrames
    // a handler of the returned frames replaced before the return: the return itself stays as it is
    const framesRewritten = framesCode.replace("  return pendingFrames;\n}", "  pendingFrames.submit = async () => {};\n  return pendingFrames;\n}");
    expect(framesRewritten).not.toBe(framesCode);
    expect(extractLeaseCallerSlice(FRAMES, framesRewritten, framesCaller.pattern, framesCaller.wholeDecls))
      .not.toBe(extractLeaseCallerSlice(FRAMES, framesCode, framesCaller.pattern, framesCaller.wholeDecls));
    const framesReturned = framesCode.replace("  return pendingFrames;\n}", "  return { ...pendingFrames, submit: async () => {} };\n}");
    expect(framesReturned).not.toBe(framesCode);
    expect(extractLeaseCallerSlice(FRAMES, framesReturned, framesCaller.pattern, framesCaller.wholeDecls))
      .not.toBe(extractLeaseCallerSlice(FRAMES, framesCode, framesCaller.pattern, framesCaller.wholeDecls));
    // the same for pendingFrames: the delivery handing it another drainPending
    const framesSwapped = pendingCode.replace(/(createPendingFrames\(\{[^}]*?)\bdrainPending, /, "$1drainPending: () => {}, ");
    expect(framesSwapped).not.toBe(pendingCode);
    expect(extractLeaseCallerSlice("apps/host/core/pending.ts", framesSwapped, pendingCaller.pattern, pendingCaller.wholeDecls))
      .not.toBe(extractLeaseCallerSlice("apps/host/core/pending.ts", pendingCode, pendingCaller.pattern, pendingCaller.wholeDecls));
    // The Codex steer's authorizePending moved from its writing callback to the end of its checkPane callback, an await
    // (thread/loaded/list) before the write: the calls keep their order, only the callback that owns the check changes.
    const steerWrite = "            await noMaskedPrompt(paneId, lease.cols(), identity);\n          }, () => {\n            authorizePending(owner, paneId, lease);\n";
    const authorizeInCheck = dispatchCode.replace(steerWrite,
      "            await noMaskedPrompt(paneId, lease.cols(), identity);\n            authorizePending(owner, paneId, lease);\n          }, () => {\n");
    expect(dispatchCode).toContain(steerWrite);
    expect(extractLeaseCallerSlice(DISPATCH, authorizeInCheck, dispatchCaller.pattern, dispatchCaller.wholeDecls))
      .not.toBe(extractLeaseCallerSlice(DISPATCH, dispatchCode, dispatchCaller.pattern, dispatchCaller.wholeDecls));

    const terminalsCaller = CALLER_PATTERNS.find((entry) => entry.file === "apps/host/core/terminals.ts")!;
    const terminalsCode = read("apps/host/core/terminals.ts");
    expect(extractLeaseCallerSlice(
      "apps/host/core/terminals.ts",
      terminalsCode.replace("holdPending(client, paneId);", "if (false) holdPending(client, paneId);"),
      terminalsCaller.pattern,
      terminalsCaller.wholeDecls,
    )).not.toBe(extractLeaseCallerSlice("apps/host/core/terminals.ts", terminalsCode, terminalsCaller.pattern, terminalsCaller.wholeDecls));

    const routesCaller = CALLER_PATTERNS.find((entry) => entry.file === "apps/host/routes/workspace-routes.ts")!;
    const routes = read("apps/host/routes/workspace-routes.ts");
    expect(extractLeaseCallerSlice("apps/host/routes/workspace-routes.ts", `${routes}\nfunction extraGitRoute() { return "/api/workspace/git/log"; }\n`, routesCaller.pattern))
      .toBe(extractLeaseCallerSlice("apps/host/routes/workspace-routes.ts", routes, routesCaller.pattern));
    expect(extractLeaseCallerSlice(routesCaller.file, routes.replace("ask: askFirstMessage", "ask: wrongPage"), routesCaller.pattern))
      .not.toBe(extractLeaseCallerSlice(routesCaller.file, routes, routesCaller.pattern));

    const controller = CALLER_PATTERNS.find((entry) => entry.file === "apps/host/core/agent-controller.ts")!;
    const code = read(controller.file);
    const slice = (text: string) => extractLeaseCallerSlice(controller.file, text, controller.pattern, controller.wholeDecls);
    expect(slice(`${code}\nexport const UNRELATED = true;\n`)).toBe(slice(code));
    for (const [step, replacement] of [
      ["first.ask(first.requester)", "first.ask(null)"],
      ["asked?.at(paneId)", "void 0"],
      ["asked?.end()", "void 0"],
      ["first.queue", "other.queue"],
      ["clientSnapshot: deliverySnapshot", "clientSnapshot: passiveSnapshot"],
      ["captureLifetime: this.sessions.captureLifetime", "captureLifetime: () => () => true"],
    ] as const) {
      const changed = code.replace(step, replacement);
      expect(changed).not.toBe(code);
      expect(slice(changed)).not.toBe(slice(code));
    }
  });

  it("covers every Next action in view.ts and every Break* constant in a broken-*.cfg", () => {
    const dir = join(repo, ".claude/skills/verify-pending-lease");
    const tla = readFileSync(join(dir, "PendingLease.tla"), "utf8");
    const view = readFileSync(join(dir, "view.ts"), "utf8");

    const nextBlock = tla.slice(tla.indexOf("Next =="), tla.indexOf("Spec ==")).replace(/\\\*.*$/gm, "");
    const actions = [...nextBlock.matchAll(/(?<!\\)\b([A-Z][A-Za-z0-9]*)\b/g)]
      .map((m) => m[1]!)
      .filter((name) => !["Next", "Clients", "Msgs", "BOOLEAN", "Over"].includes(name));
    const cases = new Set([...view.matchAll(/\bcase\s+"([A-Za-z0-9]+)"\s*:/g)].map((m) => m[1]!));
    expect(actions.filter((action) => !cases.has(action))).toEqual([]);

    const breaks = [...tla.slice(0, tla.indexOf("VARIABLES")).matchAll(/\b(Break[A-Za-z0-9]+)\b/g)].map((m) => m[1]!);
    const cfgs = readdirSync(dir).filter((name) => name.startsWith("broken-") && name.endsWith(".cfg"));
    expect(cfgs.length).toBe(breaks.length);
    for (const brk of breaks) {
      const enabledIn = cfgs.filter((cfg) => new RegExp(`\\b${brk}\\s*=\\s*TRUE\\b`).test(readFileSync(join(dir, cfg), "utf8")));
      expect(enabledIn).toHaveLength(1);
    }
  });
});

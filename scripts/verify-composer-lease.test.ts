import { expect, it } from "bun:test";
import { step } from "../.claude/skills/verify-composer-lease/view.ts";
import { fail, files, read } from "./source-scan.ts";
import { composerLeaseSlice, drift } from "./verify-composer-lease.ts";

const procedure = `Composer send-lease code changed. Before recording new pins:
1. Walk the changed declarations and their callers against .claude/skills/verify-composer-lease/ComposerLease.tla.
   Update affected actions, bounds and view.ts. A synchronous task reads one ordered prefix; do not split its reads into steps.
2. From the repo root, set TLA2TOOLS_JAR to the absolute jar path. Copy the skill outside the checkout and run every config:
   export TMPDIR="$HOME/.cache/ovis-tmp/composer-lease"
   mkdir -p "$TMPDIR" && dir=$(mktemp -d "$TMPDIR/tlc-XXXXXX") && cp -R .claude/skills/verify-composer-lease/. "$dir/" && cd "$dir"
   for cfg in *.cfg; do java -Djava.io.tmpdir="$TMPDIR" -cp "$TLA2TOOLS_JAR" tlc2.TLC -workers 8 -config "$cfg" -metadir "meta-\${cfg%.cfg}" ComposerLease.tla > "\${cfg%.cfg}.log" 2>&1; done
3. ComposerLease.cfg and passing-* must exhaust. Each finding-* and broken-* must violate its named rule.
   Compare with README.md and validate new traces against the actual code. When a finding is fixed,
   restore its timing to the main run; do not weaken an invariant or simply record new pins.
4. Only then run bun scripts/verify-composer-lease.ts --record and commit pins.json. Give the runs' results in the pull request, not in README.md.`;

it("keeps the composer lease AST pins in sync with the checked model", () => {
  fail(drift(), procedure);
});

it.each([
  ["apps/web/src/lib/composerDraft.ts", "120_000", "12_000"],
  ["apps/web/src/lib/composerDraft.ts", "draft.text !== sent", "false"],
  ["apps/web/src/lib/composerDraft.ts", "current.slice(sent.length)", "current"],
  ["apps/web/src/lib/composerDraft.ts", 'this.set(from, "", "replace")', 'this.set(to, "", "replace")'],
  ["apps/web/src/lib/composerDraft.ts", 'this.storage().setItem(agentOnlyKey(key), "1")', 'this.storage().removeItem(agentOnlyKey(key))'],
  ["apps/web/src/lib/composerDraft.ts", "this.refresh(key); }, lease.at", "this.read(key); }, lease.at"],
  ["apps/web/src/lib/composerDraft.ts", "onDraftStorage(event.key)", "onDraftStorage(null)"],
  ["apps/web/src/lib/composerDraft.ts", "if (!locks) return section() !== false", "if (!locks) return false"],
  ["apps/web/src/lib/paneMove.ts", "underSendLock(`ovis:composer-draft:${before}`", "underSendLock(`ovis:composer-draft:${after}`"],
  ["apps/web/src/components/Composer.tsx", "return underSendLock(draftKey, () =>", "return withoutLock(draftKey, () =>"],
  ["apps/web/src/components/Composer.tsx", "result.then(settle)", "result.then(ended)"],
  ["apps/web/src/components/Composer.tsx", "composerDrafts.isAgentOnly(draftKey)", "false"],
  // an early return in a send's settle skips the acknowledgement
  ["apps/web/src/components/Composer.tsx", "const settle = (result: boolean | string | DraftRefusal): void => {\n      if (result === true) {", "const settle = (result: boolean | string | DraftRefusal): void => {\n      return;\n      if (result === true) {"],
])("detects a modeled change in %s: %s", (file, before, after) => {
  const source = read(file);
  const changed = source.replace(before, after);
  expect(changed).not.toBe(source);
  expect(composerLeaseSlice(file, changed)).not.toBe(composerLeaseSlice(file, source));
});

it.each([
  ["120_000", "/* TTL */ 120_000"],
  ["const id = newReceiptId();", 'const id = "other";'],
])("ignores unmodeled edits to %s", (before, after) => {
  const file = "apps/web/src/lib/composerDraft.ts", source = read(file);
  expect(source).toContain(before);
  const changed = source.replace(before, after);
  expect(changed).not.toBe(source);
  expect(composerLeaseSlice(file, changed)).toBe(composerLeaseSlice(file, source));
});

it("ignores what a send's settle does after the acknowledgement", () => {
  const file = "apps/web/src/components/Composer.tsx", source = read(file), before = 'if (typeof result !== "boolean") setNote(result);';
  expect(source).toContain(before);
  const changed = source.replace(before, 'if (typeof result !== "boolean") setNote(null);');
  expect(composerLeaseSlice(file, changed)).toBe(composerLeaseSlice(file, source));
});

it("gives every TLC action a view label and every mutant one negative control", () => {
  const dir = ".claude/skills/verify-composer-lease";
  const model = read(`${dir}/ComposerLease.tla`);
  const next = model.slice(model.indexOf("Next =="), model.indexOf("Spec =="));
  const actions = [...next.matchAll(/\b([A-Z]\w*)\(/g)].map(hit => hit[1] ?? "");
  expect(actions).toContain("Handoff");
  for (const action of actions) expect(step(action)).not.toBeNull();
  const controls = files(`${dir}/broken-*.cfg`).map(file => read(file).match(/Mutation = "(\w+)"/)?.[1]);
  const mutations = [...model.matchAll(/Mutation [=#] "(\w+)"/g)].map(hit => hit[1]);
  expect(controls.sort()).toEqual(mutations.sort());
});

#!/usr/bin/env bun
// bun audit against scripts/deps-audit.json, the advisories accepted for now.
//
//   bun scripts/deps-audit.ts   exit 0 when bun audit reports exactly the accepted advisories, 1 with one line per
//                               problem, 2 when bun audit did not give a complete, well-formed answer
//
// A new advisory fails until it is fixed; an accepted one bun audit no longer reports fails until its entry goes, so the
// list only shrinks. bun audit's answer counts only when it is whole: exit 0 with `{}`, or exit 1 with findings, and
// nothing on stderr (it warns there about registries it skipped). scripts/deps-audit.test.ts also holds the list to the
// one at the base commit.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const RECORD = "scripts/deps-audit.json";
export type AuditRecord = { about: string; accepted: { [id: string]: { package: string; reason: string } } };
export type Found = { id: string; package: string; title: string; severity: string; url: string };
export type Child = { exitCode: number | null; stdout: string; stderr: string };

const ADVISORY_URL = /^https:\/\/github\.com\/advisories\/(GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4})$/;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function advisories(audit: unknown): Found[] {
  if (!isObject(audit)) throw new Error("bun audit --json did not print an object of packages");
  return Object.entries(audit).flatMap(([pkg, list]) => {
    if (!Array.isArray(list) || list.length === 0) throw new Error(`bun audit --json gave ${pkg} no list of advisories`);
    return list.map((advisory: unknown) => {
      if (!isObject(advisory) || typeof advisory["url"] !== "string" || typeof advisory["title"] !== "string" || typeof advisory["severity"] !== "string") {
        throw new Error(`bun audit --json gave ${pkg} an advisory without url, title and severity`);
      }
      const id = ADVISORY_URL.exec(advisory["url"])?.[1];
      if (id === undefined) throw new Error(`bun audit named an advisory of ${pkg} that is not a GitHub advisory URL: ${advisory["url"]}`);
      return { id, package: pkg, title: advisory["title"], severity: advisory["severity"], url: advisory["url"] };
    });
  });
}

export function auditProblems(found: readonly Found[], record: AuditRecord): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const advisory of found) {
    seen.add(advisory.id);
    const entry = record.accepted[advisory.id];
    if (entry && entry.package === advisory.package) continue;
    problems.push(`${advisory.package}: ${advisory.severity} ${advisory.id} ${advisory.title} (${advisory.url}). Fix: update the package past the vulnerable range (bun update, or an override in package.json); a new advisory is not added to ${RECORD}`);
  }
  for (const [id, entry] of Object.entries(record.accepted)) {
    if (!seen.has(id)) problems.push(`${entry.package}: ${id} is accepted in ${RECORD} but bun audit no longer reports it. Fix: remove its entry`);
  }
  return problems;
}

export const readRecord = (text: string): AuditRecord => JSON.parse(text) as AuditRecord;

export function verdict(child: Child, record: AuditRecord): { code: 0 | 1 | 2; lines: string[] } {
  if (child.stderr.trim() !== "") return { code: 2, lines: [`bun audit wrote to stderr, so its answer may be partial: ${child.stderr.trim()}`] };
  if (child.exitCode !== 0 && child.exitCode !== 1) return { code: 2, lines: [`bun audit exited ${child.exitCode}`] };
  let found: Found[];
  try {
    found = advisories(JSON.parse(child.stdout));
  } catch (error) {
    return { code: 2, lines: [`bun audit --json: ${(error as Error).message}`] };
  }
  if ((child.exitCode === 0) !== (found.length === 0)) return { code: 2, lines: [`bun audit exited ${child.exitCode} with ${found.length} advisories`] };
  const problems = auditProblems(found, record);
  return problems.length ? { code: 1, lines: problems } : { code: 0, lines: [`bun audit: only the advisories accepted in ${RECORD}`] };
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const audit = Bun.spawnSync(["bun", "audit", "--json"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const { code, lines } = verdict({ exitCode: audit.exitCode, stdout: audit.stdout.toString(), stderr: audit.stderr.toString() }, readRecord(readFileSync(join(root, RECORD), "utf8")));
  for (const line of lines) (code === 2 ? console.error : console.log)(line);
  process.exit(code);
}

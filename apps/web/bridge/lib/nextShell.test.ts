import { expect, it } from "bun:test";
import { nextAddress, nextPane, firstOf } from "./nextShell.ts";

const PC = "a".repeat(32), OTHER = "b".repeat(32), at = `https://app.test/s/${PC}/`;
const leads = (url: string): string | null => nextAddress(url, (id) => id === PC);

it("leads from the earlier address of a pane to the same one on the page of its PC, whichever PC it is on", () => {
  expect(leads(at)).toBe(`/s/${PC}/next/#/`);
  expect(leads(`${at}#machine=local&pane=w1%3Ap2&view=chat`)).toBe(`/s/${PC}/next/#/pc/${PC}/pane/w1%3Ap2`);
  expect(leads(`${at}?machine=shell-pc-${OTHER}&pane=w1%3Ap2&view=terminal`)).toBe(`/s/${PC}/next/#/pc/${OTHER}/pane/w1%3Ap2/terminal`);
  expect(leads(`${at}#machine=local&pane=p1&view=chat&file=notes%2Fa.md`)).toBe(`/s/${PC}/next/#/pc/${PC}/pane/p1/file/notes%2Fa.md`);
  // one that the page's PC reaches, and no device of its own
  expect(nextPane(PC, "build-box", "p1")).toBe(`/pc/${PC}/pc/build-box/pane/p1`);
});

it("leads a link for new work to the form there, with all that it says", () => {
  expect(leads(`${at}?new=workspace&cwd=%2Fsrv&name=Fix&agent=codex&first=Go`)).toBe(`/s/${PC}/next/#/pc/${PC}/new?cwd=%2Fsrv&name=Fix&agent=codex&first=Go`);
  expect(leads(`${at}#machine=shell-pc-${OTHER}&ws=w2-shop&pane=w2%3Ap1&view=chat&new=tab&agent=shell`)).toBe(`/s/${PC}/next/#/pc/${OTHER}/new/w2-shop?agent=shell`);
  expect(leads(`${at}?new=tab&ws=&pane=w2%3Ap1`)).toBe(`/s/${PC}/next/#/pc/${PC}/new/w2`);
  expect(leads(`${at}?new=workspace&machine=box`)).toBe(`/s/${PC}/next/#/pc/${PC}/pc/box/new`);
});

it("leads a link to a file in a tab of its own to its page there", () => {
  expect([`${at}#read=%2Fsrv%2Fa%20b.md%23L3&machine=local`, `${at}?read=~%2Fa.md&machine=shell-pc-${OTHER}`].map(leads)).toEqual([`/s/${PC}/next/#/pc/${PC}/file/%2Fsrv%2Fa%20b.md%23L3`, `/s/${PC}/next/#/pc/${OTHER}/file/~%2Fa.md`]);
});

it("leads nowhere from a link to pair with, and to no PC that is not ready", () => {
  for (const own of ["#offer=x", "#settings=devices", "?file=a.md", "#read=a.md&settings=usage", "#new=1", "?pane=p1#offer=x"]) expect(leads(at + own)).toBeNull();
  expect(leads(`https://app.test/s/${OTHER}/`)).toBeNull();
  expect(leads("https://app.test/#my-pcs")).toBeNull();
});

it("leads to the first page of the very PC that is not reached, or of that which passes it on", () => {
  const page = "0".repeat(32), other = "a".repeat(32);
  expect(["", `/pc/${other}`, `/pc/${other}/pc/behind`, "/pc/behind"].map((address) => firstOf(page, address))).toEqual([`/s/${page}/`, `/s/${other}/`, `/s/${other}/`, `/s/${page}/`]);
});

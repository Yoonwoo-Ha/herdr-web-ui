import { expect, it } from "bun:test";
import { newTree, type Tree, treeFor, treeName } from "./tree-names.ts";

const proposed: Tree = { branch: "worktree/clear-valley-41ab", proposed: true, base: "", name: null };
const branchFor = (message: string): string => treeFor(proposed, message).branch;

it("calls a worktree by its first message", () => {
  const tree = treeFor(proposed, "\n  Please fix the login error\nIt says 500.");
  expect(tree.branch).toBe("worktree/fix-login-error-41ab");
  expect(treeName(tree)).toBe("Please fix the login error");
});

it("keeps the proposed name where nothing is written", () => {
  const tree = newTree();
  expect(treeFor(tree, " \n ")).toEqual(tree);
  expect(tree.branch).toMatch(/^worktree\/[a-z]+-[a-z]+-[0-9a-f]{4}$/);
});

it("calls the branch in the language of the message", () => {
  expect(treeFor(proposed, "로그인 오류 고쳐줘")).toMatchObject({ branch: "worktree/로그인-오류-고쳐줘-41ab", name: "로그인 오류 고쳐줘" });
  expect(branchFor("1번으로 진행해")).toBe("worktree/1번으로-진행해-41ab");
  expect(branchFor("PR 8772 리뷰해줘")).toBe("worktree/pr-8772-리뷰해줘-41ab");
  expect(branchFor("ログインのエラーを直して。")).toBe("worktree/ログインのエラーを直して-41ab");
  expect(branchFor("修复登录错误，然后测试")).toBe("worktree/修复登录错误-然后测试-41ab");
  expect(branchFor("Почини Йогурт")).toBe("worktree/почини-йогурт-41ab");
  expect(branchFor("लॉगिन ठीक करो")).toBe("worktree/लॉगिन-ठीक-करो-41ab");
  expect(branchFor("Réparer l'écran")).toBe("worktree/reparer-lecran-41ab");
});

it("has one way to write a letter, and none that is not seen", () => {
  expect(branchFor("로그인 오류".normalize("NFD"))).toBe("worktree/로그인-오류-41ab");
  expect(branchFor("ㅋㅋ 로\u200b그인 \u3164 🙂")).toBe("worktree/로그인-41ab");
  for (const none of ["ㅋㅋㅋ", "🙂", "123", "？！"]) expect(branchFor(none)).toBe(proposed.branch);
});

it("leaves what somebody wrote", () => {
  const branch = { ...proposed, branch: "feat/mine", proposed: undefined };
  expect(treeFor(branch, "Fix login")).toBe(branch);
  expect(treeName(branch)).toBe("feat-mine");
  expect(treeFor({ ...proposed, name: "Mine" }, "Fix login")).toMatchObject({ branch: "worktree/fix-login-41ab", name: "Mine" });
  // also a name that was emptied
  expect(treeFor({ ...proposed, name: "" }, "Fix login").name).toBe("");
});

it("puts no address, path, mail or key into a branch", () => {
  expect(branchFor(`Fix https://example.com/?key=1 in /home/somebody/app for me@example.com token=abc ${"k3y".repeat(10)}`)).toBe("worktree/fix-in-for-41ab");
  expect(treeFor(proposed, "https://example.com/issues/1")).toEqual(proposed);
  // also where no space is before or after it
  for (const secret of ["https://example.com/x", "me@example.com", "k3y".repeat(10)]) expect(branchFor(`修复${secret}的错误 登录`)).toBe("worktree/登录-41ab");
});

it("puts no bare host or number of one into a branch, also in wide letters, and keeps files and versions", () => {
  for (const secret of ["192.168.1.10", "192.168.1.10:22", "internal.example.com", "example.com에서", "a.ts.example.com", "localhost:3000", "fe80::1", "TOKEN＝secret", "me＠example.com", "example．com"]) expect([secret, branchFor(`Fix ${secret}`)]).toEqual([secret, "worktree/fix-41ab"]);
  expect(branchFor("Fix login.tsx.")).toBe("worktree/fix-login-tsx-41ab");
  expect(branchFor("Fix login.tsx에서")).toBe("worktree/fix-login-tsx에서-41ab");
  expect(branchFor("Release v0.6.1")).toBe("worktree/release-v0-6-1-41ab");
});

it("cuts a long message", () => {
  const tree = treeFor(proposed, "Rearrange authentication everywhere across several repositories immediately");
  expect(tree.branch).toBe("worktree/rearrange-authentication-everywhere-41ab");
  expect(tree.name).toBe("Rearrange authentication everywhere…");
  // a rare letter that JavaScript counts as two is one
  expect(branchFor("\u{20000}".repeat(21))).toBe(`worktree/${"\u{20000}".repeat(21)}-41ab`);
  expect(branchFor("修".repeat(90))).toBe(`worktree/${"修".repeat(24)}-41ab`);
  expect(Array.from(treeFor(proposed, "가".repeat(90)).name!)).toHaveLength(40);
});

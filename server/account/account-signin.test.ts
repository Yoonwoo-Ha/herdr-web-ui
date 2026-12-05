import { expect, test } from "bun:test";
import { accountSignInRefusal } from "./account-signin.ts";

test("only an app negotiating account errors receives not_listed", () => {
  expect(accountSignInRefusal({ refused: "not_listed" }, true).code).toBe("not_listed");
  expect(accountSignInRefusal({ refused: "not_listed" }, false).code).toBe("auth_failed");
});

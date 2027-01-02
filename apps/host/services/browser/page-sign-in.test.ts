import { expect, it } from "bun:test";
import { Window } from "happy-dom";
import type { PageWindow } from "./controlled-page.ts";
import { signInOn } from "./page-sign-in.ts";

/** A page with that in it, which finds what a script looks for there. */
const pageOf = (html: string, loading = false): PageWindow => {
  const { document } = new Window();
  document.body.innerHTML = html;
  return {
    way: () => ({ loading, back: false, forward: false }),
    evaluate: async (script: unknown) => ({ has: document.querySelector(JSON.parse(/\{"selector":("(?:[^"\\]|\\.)*")\}/.exec(String(script))![1]!) as string) !== null, frames: 0 }),
  } as unknown as PageWindow;
};

it("knows a page where somebody signs in by the field for a password or a code, whatever that is called, and one where that may go on", async () => {
  for (const [is, fields] of [
    ["asks", ['type="password"', 'autocomplete="section-a one-time-code"', 'name="otp"', 'id="otpCode"', 'name="sms_otp"', 'id="totp"', 'name="user[passcode]"']],
    // a word that has those letters in it makes no code of a field, but one that is over is not taken for that
    ["may", ['name="verification_code"', 'id="code"', 'name="pin"', 'name="footprint"', 'placeholder="인증번호 6자리"', 'aria-label="Verification code"']],
    ["none", ['name="email"', 'id="zipcode"', 'name="spinner"', 'type="search"', 'placeholder="이름"']],
  ] as const) for (const field of fields) expect([field, await signInOn(pageOf(`<form><input ${field}></form>`))]).toEqual([field, is]);
  expect(await signInOn(pageOf('<input type="password">', true))).toBeUndefined();
});

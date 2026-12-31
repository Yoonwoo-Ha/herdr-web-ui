import { afterEach, expect, it } from "bun:test";
import { SignIn } from "./sign-in.ts";

const made: SignIn[] = [];
afterEach(() => { for (const one of made.splice(0)) one.end(); });
const signIn = (waitMs?: number): { it: SignIn; opened: string[] } => { const opened: string[] = [], one = new SignIn(async (page) => { opened.push(page); }, () => "Done", waitMs); made.push(one); return { it: one, opened }; };
const PAGE = "https://account.ovis.sh/v1/signin/github?state=s1";

it("opens the page in the browser and gives what that came back with, once, to an address of this PC alone", async () => {
  const { it: one, opened } = signIn(), at = await one.returns();
  expect(at).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  const back = one.open(PAGE);
  // whatever else finds the port ends nothing
  for (const [path, method] of [["/callback?state=s2&code=c", "GET"], ["/callback?state=s1", "GET"], ["/?state=s1&code=c", "GET"], ["/callback?state=s1&code=c", "POST"]] as const) expect((await fetch(new URL(path, at), { method })).status).toBe(404);
  const answer = await fetch(`${at}?state=s1&code=c1`);
  expect([answer.status, await answer.text()]).toEqual([200, expect.stringContaining("Done")]);
  expect([await back, opened]).toEqual(["state=s1&code=c1", [PAGE]]);
  await expect(fetch(`${at}?state=s1&code=c1`)).rejects.toThrow();
});

it("says so where a provider refuses, and leaves the page to read why", async () => {
  const { it: one } = signIn(), at = await one.returns(), back = one.open(PAGE);
  await fetch(`${at}?state=s1&error=access_denied`);
  expect(await back).toBe("state=s1&error=access_denied");
});

it("ends the one before as another begins, and after a while by itself", async () => {
  const { it: one } = signIn(50);
  await one.returns();
  const first = one.open(PAGE).catch((error: Error) => error.message);
  await one.returns();
  expect(await first).toContain("called off");
  expect(await one.open(PAGE).catch((error: Error) => error.message)).toContain("too long");
});

it("opens nothing that is no page to sign in at", async () => {
  const { it: one, opened } = signIn();
  await expect(one.open(PAGE)).rejects.toThrow();
  await one.returns();
  for (const page of ["http://account.ovis.sh/?state=s1", "https://account.ovis.sh/", "file:///etc/passwd?state=s1"]) await expect(one.open(page)).rejects.toThrow();
  expect(opened).toEqual([]);
});

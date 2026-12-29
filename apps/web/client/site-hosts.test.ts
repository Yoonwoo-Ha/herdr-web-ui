import { expect, it } from "bun:test";
import { siteOf } from "./site-hosts.ts";

it("knows a site by the end of its name alone, so that no other one borrows its sign", () => {
  expect(["https://github.com/a/b", "https://docs.github.com/", "https://ko.wikipedia.org/wiki/A", "https://youtu.be/x", "https://GitHub.com."].map(siteOf)).toEqual(["github", "github", "wikipedia", "youtube", null]);
  expect(["https://github.com.example.net/", "https://notgithub.com/", "https://github.com@example.net/", "https://example.net/github.com", "http://localhost:3000/", "https://", "https://a.github.io/"].map(siteOf)).toEqual([null, null, null, null, null, null, null]);
});

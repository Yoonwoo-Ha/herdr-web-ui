// A pull request's title and description rules, one copy for both of their checks: pr-title.yml on the event's payload
// (quick feedback, rerun on an edit) and ci.yml's CI verdict on the pull request's current title and description, read
// from the API when the run decides (a title edited after the pull request's CI still counts in the merge queue run).
// node scripts/pr-title-check.mjs [file]: the file holds {"pull_request": {"title", "body"}}; without one the event's
// payload (GITHUB_EVENT_PATH) is read, and an event other than a pull request has no title to check.
// node scripts/pr-title-check.mjs --pull N checks pull request N: from the event's payload when this is the first attempt of that
// pull request's own run (GITHUB_EVENT_NAME pull_request, payload number N; no API call), else its current title and description
// (a rerun, GITHUB_RUN_ATTEMPT above 1, gets the first attempt's payload again, with the title from before an edit) with one GraphQL
// query (GITHUB_GRAPHQL_URL, else GITHUB_API_URL's /graphql; GITHUB_REPOSITORY; GH_TOKEN or GITHUB_TOKEN when set). A rate
// limit, a server error or no answer is asked again after a pause (Retry-After when given, else 10, 20 then 40 s;
// PR_TITLE_RETRY_MS scales them; each try is bounded by PR_TITLE_TRY_MS, 20 s), each try logging the answer's rate-limit headers; still no answer after the last try
// fails the check (closed, never open).
import fs from "node:fs";
const pullArg = process.argv[2] === "--pull" ? process.argv[3] : undefined;
const file = pullArg === undefined ? process.argv[2] : undefined;
let current;
if (pullArg !== undefined) {
  if (!/^[1-9][0-9]{0,9}$/.test(pullArg)) {
    console.log("::error title=Pull request title::--pull takes a pull request number.");
    process.exit(1);
  }
  // the first attempt of a pull request's own run: its event's payload is that pull request, read without asking the API
  let payload;
  try { payload = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8")).pull_request; } catch { payload = undefined; }
  const rerun = Number(process.env.GITHUB_RUN_ATTEMPT ?? 1) > 1;
  if (!rerun && process.env.GITHUB_EVENT_NAME === "pull_request" && String(payload?.number) === pullArg) {
    current = { title: payload.title, body: payload.body };
  }
}
if (pullArg !== undefined && current === undefined) {
  const [owner, name] = (process.env.GITHUB_REPOSITORY ?? "").split("/");
  const endpoint = process.env.GITHUB_GRAPHQL_URL ?? `${process.env.GITHUB_API_URL ?? "https://api.github.com"}/graphql`;
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  const query = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { title body state number } } }";
  const scale = Number(process.env.PR_TITLE_RETRY_MS ?? 1000) / 1000;
  const pauses = [10, 20, 40];
  const TRIES = pauses.length + 1;
  const tryMs = Number(process.env.PR_TITLE_TRY_MS ?? 20000);
  let pull, why = "no answer";
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ query, variables: { owner, name, number: Number(pullArg) } }),
      // one bound for the headers and the body together: a server that stops answering is no answer, asked again
      signal: AbortSignal.timeout(tryMs),
    }).catch(() => null);
    const limit = response ? ["limit", "remaining", "used", "reset", "resource"].map((key) => `${key}=${response.headers.get(`x-ratelimit-${key}`) ?? "-"}`).join(" ") : "no answer";
    console.log(`Pull request ${pullArg}'s title, try ${attempt + 1}: ${response ? `HTTP ${response.status}` : "no answer"}, rate limit ${limit}`);
    const answer = response?.ok ? await response.json().catch(() => null) : null;
    const errors = Array.isArray(answer?.errors) ? answer.errors : [];
    // no answer, or a 200 whose body never came whole, counts as no answer
    const limited = !response || (response.ok && answer === null) || response.status === 429 || response.status >= 500 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0")
      || errors.some((entry) => entry?.type === "RATE_LIMITED");
    if (response?.ok && answer && errors.length === 0) { pull = answer.data?.repository?.pullRequest; break; }
    why = response?.ok && answer === null ? "no whole answer" : response ? (errors.length ? `GraphQL: ${errors.map((entry) => entry?.type ?? entry?.message).join(", ")}` : `HTTP ${response.status}`) : "no answer";
    if (!limited || attempt + 1 >= TRIES) break;
    const after = Number(response?.headers.get("retry-after"));
    const seconds = Number.isFinite(after) && after > 0 ? Math.min(after, 60) : pauses[attempt];
    console.log(`Asking again in ${seconds} s`);
    await new Promise((resolve) => setTimeout(resolve, seconds * scale * 1000));
  }
  if (pull === undefined) {
    console.log(`::error title=Pull request title::Pull request ${pullArg}'s current title could not be read (${why}).`);
    process.exit(1);
  }
  const { title, body, state, number } = pull ?? {};
  // a queued pull request is open; a closed one, or another number, is no title of this run's
  if (state !== "OPEN" || String(number) !== pullArg) {
    console.log(`::error title=Pull request title::Pull request ${pullArg} is not an open pull request (state: ${typeof state === "string" ? state.toLowerCase() : "unknown"}).`);
    process.exit(1);
  }
  current = { title, body };
}
if (current === undefined && file === undefined && process.env.GITHUB_EVENT_NAME !== "pull_request") {
  console.log("Not a pull request: no title to check.");
  process.exit(0);
}
const error = (heading, message) => {
  console.log(`::error title=${heading}::${message}`);
  process.exit(1);
};
const fail = (reason) => error("Pull request title", `The title must read type(scope): summary, for example fix(chat): keep the finished turn finished after Send. ${reason}`);
const notEnglish = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
let pull = current;
if (pull === undefined) {
  try {
    pull = JSON.parse(fs.readFileSync(file ?? process.env.GITHUB_EVENT_PATH, "utf8")).pull_request;
  } catch {
    fail("The event payload could not be read.");
  }
}
const title = pull?.title;
if (typeof title !== "string") fail("The event payload has no pull request title.");
if (/[\u0000-\u001f\u007f\u2028\u2029]/u.test(title)) fail("It must be one line without control characters.");
if (title !== title.trim()) fail("It must not start or end with whitespace.");
const match = /^([a-z][a-z0-9-]*)\(([^()]*)\): (.*)$/u.exec(title);
if (!match) fail("It needs a lowercase type, a scope in parentheses, then a colon and one space.");
const [, , scope, summary] = match;
if (scope.trim() === "" || scope !== scope.trim()) fail("The scope must be nonempty, without surrounding whitespace.");
if (summary.trim() === "" || summary !== summary.trim()) fail("The summary must be nonempty and follow exactly one space.");
if (notEnglish.test(title)) error("Pull request title", "The title must be in English: it has Hangul, CJK ideographs or kana.");
const body = pull.body ?? "";
if (typeof body !== "string") error("Pull request description", "The event payload's description is not text.");
const line = body.split("\n").findIndex((text) => notEnglish.test(text));
if (line >= 0) error("Pull request description", `The description must be in English: line ${line + 1} has Hangul, CJK ideographs or kana.`);
console.log("The title matches type(scope): summary, and the title and description are in English.");

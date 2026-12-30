import { expect, it } from "bun:test";
import { join } from "node:path";
import { concealed, HIDDEN, redacted } from "./secrets.ts";

interface Case { input?: string; inputParts?: string[]; output?: string; outputParts?: string[] }
const { texts, overlapPrefixes, overlapCards } = await Bun.file(join(import.meta.dir, "secrets.fixture.json")).json() as { texts: Case[]; overlapPrefixes: string[]; overlapCards: string[] };
/** In parts, as in the fixture. */
const PEM = ["-----BE", "GIN PRI", "VATE KEY-----"].join("");
const cases = texts.map(({ input, inputParts, output, outputParts }) => [input ?? inputParts!.join(""), output ?? outputParts!.join("")] as const);

it("takes out what GOAT 2 takes out, and leaves what that leaves", () => {
  expect(cases.length).toBeGreaterThan(500);
  expect(cases.filter(([input, output]) => redacted(input) !== output).map(([input, output]) => [input, redacted(input), output])).toEqual([]);
});

it("finds nothing more in what it has taken secrets out of", () => {
  expect(cases.flatMap(([, output]) => redacted(output) === output ? [] : [[output, redacted(output)]])).toEqual([]);
});

it("takes out each card beside a number that looks like one", () => {
  for (const prefix of overlapPrefixes) for (const card of overlapCards) expect([prefix, card, redacted(`${prefix} ${card}`).endsWith("[REDACTED]")]).toEqual([prefix, card, true]);
});

it("takes out a private key once, and reads on behind it", () => {
  expect([`Authorization:${PEM}`, `${PEM}-token =1`].map(redacted)).toEqual(["Authorization:[REDACTED]", "[REDACTED]-token [REDACTED]"]);
});

it("takes about as long for a long text as for as many short ones, whatever is in it", () => {
  const worst: (string | [start: string, again: string])[] = ["?", "&", '"', '"a":', "\n ", " eyJaaaaa.", " Bearer ", "4111 ", "visa2-4111 1111 1111 1112 ", "%41", " --a", "--a-", " --token ", "key ", " 0123456789abcdef", '\\"', '\\"x\\":\\"', `${PEM}\n`, `${PEM} a `, " basic ", "https://a:b ", "token=a..", `${"a".repeat(64)}=1 `, ["otp", "auth://"].join(""),
    [`${PEM}\n`, "Comment: a "], [`${PEM}\n`, "Comment: a b\n"], [`${PEM} `, "Version:"], [`${PEM}\n`, "aaaa "], [`${PEM}\n`, " "], ["https://", "a,"], ["https://a:", "8,"]];
  for (const one of worst) {
    const [start, again] = typeof one === "string" ? ["", one] : one;
    // one more each time at first: what each makes twice as slow would never end with the long one, or be given up by Bun after a second
    for (const times of [...Array.from({ length: 30 }, (_, n) => n + 1), Math.ceil(100_000 / again.length)]) {
      const text = start + again.repeat(times), from = process.cpuUsage();
      redacted(text);
      // of a processor's time, as a busy PC lets this wait: under 1 ms for a short one, and in proportion some 50 ms for the long one
      expect([one, times, process.cpuUsage(from).user / 1_000 < (times > 30 ? 5_000 : 150)]).toEqual([one, times, true]);
    }
  }
}, 60_000);

it("knows what GOAT 2 does not: a key without its end, however it is told, and every sign that a password in an address may have", () => {
  const row = "MIIEabcdefghijklmnop1234567890ABCDEFGHIJKLMNOPabcdefghijklmnopqrs", key = `${PEM}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,AB12\n\n${row}\n${row}`, end = PEM.replace("BEGIN", "END");
  for (const one of [key, `${key}\n${end}`, `${PEM}\n${row}\n${row}`]) for (const text of [one, one.replaceAll("\n", " "), one.replaceAll("\n", "\\n"), one.replaceAll("\n", "\r\n")]) expect([text, redacted(text)]).toEqual([text, "[REDACTED]"]);
  expect([`${PEM} test it now`, `${PEM}\nNextLine`, `${PEM}\n${row}\n${end}\nIt works.`].map(redacted)).toEqual(["[REDACTED] test it now", "[REDACTED]\nNextLine", "[REDACTED]\nIt works."]);
  expect(redacted("psql postgres://app:p&s;s,(w)@db.example/shop, https://a:b,c@d.example")).toBe("psql postgres://app:[REDACTED]@db.example/shop, https://a:[REDACTED]@d.example");
  // a port, and somebody's address behind it
  for (const plain of ["http://localhost:8080,me@example.com", "https://localhost:3000&next=me@example.com", "[it](https://host:8080)(me@example.com)"]) expect(redacted(plain)).toBe(plain);
});

it("reads of a long text as much as what is shown of it needs", () => {
  // the first part that is read ends within the password, and is short once the token is hidden
  expect(concealed(`token=${"t".repeat(3_970)} {"password":"hunter2 correct"}`, 300)).toBe(`token=${HIDDEN} {"password":"${HIDDEN}"}`);
  const long = `${"a b\n".repeat(10_000)}deploy --token abc123`;
  expect([concealed(long, 300), concealed(long)]).toEqual([long.slice(0, 4_000), long.replace("abc123", HIDDEN)]);
  expect(concealed("deploy --token abc123", 5)).toBe(`deploy --token ${HIDDEN}`);
  // the first part, and all that is read, end just before the end of a key, whose last line is short, or within that end
  const row = "MIIEabcdefghijklmnop1234567890ABCDEFGHIJKLMNOPabcdefghijklmnopqrs", last = "\nshortTail12\n", end = PEM.replace("BEGIN", "END");
  for (const [read, now] of [[4_000, `token=${HIDDEN}\n${HIDDEN}\nIt works.`], [32_000, `token=${HIDDEN}\n…`]] as const) for (const ofEnd of ["", "-----END ", end.slice(0, -1)]) {
    const key = `${PEM}\n${row}${last}`, text = `token=${"t".repeat(read - 7 - key.length - ofEnd.length)}\n${key}${end}\nIt works.`;
    expect([text.slice(0, read).endsWith(last + ofEnd), concealed(text, 300)]).toEqual([true, now]);
  }
  // nobody knows what a line holds whose end is too far away: the lines before it are told
  expect([`token=${"t".repeat(31_970)} {"password":"hunter2 correct"}`, `Write it?\n{"password":"hunter2${" x".repeat(20_000)}"}`, "a b ".repeat(10_000)].map((text) => concealed(text, 300))).toEqual(["…", "Write it?\n…", "…"]);
});

it("hides what an agent asks to run and says, and nothing of what it is about", () => {
  const key = ["sk", "-proj-", "a1B2c3D4e5F6g7H8i9J0"].join(""), token = ["ghp", "_", "0123456789abcdefghijABCDEFGHIJ456789"].join("");
  expect([
    concealed(`Allow command?\ncurl -H "Authorization: Bearer ${key}" https://api.example.com/v1/models`),
    concealed(`export OPENAI_API_KEY=${key} && bun test`), concealed(`git clone https://me:${token}@github.com/ovis-sh/ovis`), concealed(`psql postgres://app:hunter2@db:5432/shop -c "select 1"`), concealed("deploy --token abc123 --env prod"),
  ]).toEqual([
    `Allow command?\ncurl -H "Authorization: Bearer ${HIDDEN}" https://api.example.com/v1/models`,
    `export OPENAI_API_KEY=${HIDDEN} && bun test`, `git clone https://me:${HIDDEN}@github.com/ovis-sh/ovis`, `psql postgres://app:${HIDDEN}@db:5432/shop -c "select 1"`, `deploy --token ${HIDDEN} --env prod`,
  ]);
  expect(concealed('{"max_tokens": 1e3, "output_tokens": .5, "x_tokens": 1.2.3}')).toBe(`{"max_tokens": 1e3, "output_tokens": .5, "x_tokens": "${HIDDEN}"}`);
  // so many tokens are no token, and several of them are
  expect(concealed(`curl https://api.example.com/v1?max_tokens=64&api_key=k1 -d '{"max_tokens": 1024, "usage": {"output_tokens":30}, "refresh_tokens": "r1", "token": 482913}'`))
    .toBe(`curl https://api.example.com/v1?max_tokens=64&api_key=${HIDDEN} -d '{"max_tokens": 1024, "usage": {"output_tokens":30}, "refresh_tokens": "${HIDDEN}", "token": "${HIDDEN}"}'`);
  for (const plain of ["The token count went down by 40%.", "I fixed the session cookie, and all 214 tests pass.", "Allow command?\ngit push origin feat/export-guard", "비밀번호 재설정 화면을 고쳤어요. 토큰 갱신도 확인했습니다.", "commit 5d6e48541e0f3a1c2b4d5e6f708192a3b4c5d6e7 is on main", "src/auth/token.ts:41 returns a Promise<Token>", "Which password rule do you want: 8 or 12 characters?", ""]) expect(concealed(plain)).toBe(plain);
});

import { expect, test } from "bun:test";
import { fc } from "./property.test-helpers.ts";
import { secretPrompt } from "./secret-prompt.ts";

const name = fc.string({ unit: fc.constantFrom("a", "B", "7", "x", "-"), minLength: 1, maxLength: 12 });

test("wrapping a prompt at its display width preserves the detected prompt (#3177)", () => {
  const wide = fc.string({ unit: fc.constantFrom("한", "글", "界", "字"), minLength: 2, maxLength: 12 });
  fc.assert(fc.property(wide, wide, fc.integer({ min: 0, max: 4 }), (head, tail, indent) => {
    const opening = "Password for ";
    const row = " ".repeat(indent) + opening + head;
    const columns = indent + opening.length + 2 * head.length;
    expect(secretPrompt(`${row}\n${tail}:  `, columns)).toBe(`${opening}${head}${tail}:`);
  }));
});

test("colons within Git remotes, SSH hosts and key paths do not terminate the prompt (#3566)", () => {
  fc.assert(fc.property(name, name, fc.integer({ min: 1024, max: 65535 }), (user, host, port) => {
    const prompts = [
      `Password for 'https://${user}@${host}.example:${port}/repo':`,
      `${user}@[2001:db8::${port.toString(16)}]'s password:`,
      `Enter passphrase for /tmp/${user}:${host}:`,
    ];
    expect(prompts.map((prompt) => secretPrompt(prompt))).toEqual(prompts);
  }));
});

test("password prompts with a user-and-host prefix are recognized with either width of colon (#3591)", () => {
  fc.assert(fc.property(name, name, fc.constantFrom(":", "："), fc.boolean(), (user, host, colon, doas) => {
    const prompt = `${doas ? "doas " : ""}(${user}@${host}) Password${colon}`;
    expect(secretPrompt(`Last login\n  ${prompt}  \n`)).toBe(prompt);
  }));
});

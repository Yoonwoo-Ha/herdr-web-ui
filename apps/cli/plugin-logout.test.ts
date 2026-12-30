import { describe, expect, test } from "bun:test";
import { bytesToHex } from "@noble/hashes/utils.js";
import { importPublicKey } from "../../packages/mux/relay-e2ee.ts";
import { memberRow, pairingPc } from "../host/account/pairing.test-helpers.ts";
import { PcAccountState } from "../host/account/pc-binding.ts";
import { openPcAccountSocket } from "../host/account/recovery-server.ts";
import { askRecovery } from "../host/account/recovery.ts";
import { leaveAccountListing, parseAccountStatusReply, runLogout, type LogoutIo } from "./plugin-logout.ts";

function io(options: { terminal?: boolean; answers?: string[]; platform?: NodeJS.Platform; unreachable?: boolean; writeError?: string } = {}) {
  const sent: Parameters<LogoutIo["send"]>[0][] = [];
  const prompts: string[] = [];
  const out: string[] = [];
  const answers = [...(options.answers ?? [])];
  const value: Pick<LogoutIo, "out" | "terminal" | "platform" | "ask" | "send"> = {
    out: (text) => { out.push(text); },
    terminal: options.terminal ?? true,
    platform: options.platform ?? "linux",
    ask: async (question) => { prompts.push(question); out.push(question); return answers.shift() ?? ""; },
    send: async (request) => {
      if (options.unreachable) throw new Error("ENOENT");
      sent.push(request);
      return options.writeError ? { error: options.writeError } : { revoked: 2 };
    },
  };
  return { value, sent, prompts, text: () => out.join("") };
}

describe("ovis logout", () => {
  const serverId = "a".repeat(32);
  const inAccount = async () => ({ account: "acct_1", members: 2, serverId });

  test("Revoke all, after a typed yes at a terminal, said as leaving the account", async () => {
    const at = io({ answers: ["yes"] });
    expect(await runLogout({ ...at.value, label: "desk", account: inAccount, leave: async () => false })).toBe(0);
    expect(at.sent).toEqual([{ act: "revoke_all", account: "acct_1", server_id: serverId }]);
    expect(at.prompts).toEqual(["Leave the account? Type yes: "]);
    expect(at.text()).toContain("This PC (desk) is in Ovis account acct_1, with 2 devices of it.");
    expect(at.text()).toContain("This PC left Ovis account acct_1. 2 devices were revoked.");
  });

  test("says why no device gets in, where the PC stays closed after the Revoke all", async () => {
    const at = io({ answers: ["yes"] });
    expect(await runLogout({ ...at.value, send: async () => ({ revoked: 0, closed: "Revoke all is waiting." }), label: "desk", account: inAccount, leave: async () => true })).toBe(0);
    expect(at.text()).toContain("No device gets in here yet. Revoke all is waiting.");
  });

  test("says that the revoked devices stay out after the next login, and how each comes back", async () => {
    const at = io({ answers: ["yes"] });
    await runLogout({ ...at.value, label: "desk", account: inAccount, leave: async () => true });
    expect(at.text()).toMatch(/To join again: ovis login\nThe devices revoked here stay out after that\. On each, sign out of your Ovis account and in again/);
    // a PC that never had the account's list knows only some of its devices, and the rest are not kept out
    expect(at.text()).toContain("A device of your account that this PC does not know yet can use it once it joins again.");
  });

  test("names the account in the short form ovis login uses, never its whole id", async () => {
    const at = io({ answers: ["no"] });
    await runLogout({ ...at.value, label: "desk", account: async () => ({ account: "acct_0123456789abcdef", members: 1, serverId }), leave: async () => false });
    expect(at.text()).toContain("This PC (desk) is in Ovis account acct_0123456, with 1 device of it.");
    expect(at.text()).not.toContain("789abcdef");
  });

  test.each(["y", "", "YES please"])("%j is not yes: nothing is sent", async (answer) => {
    const at = io({ answers: [answer] });
    expect(await runLogout({ ...at.value, label: "desk", account: inAccount, leave: async () => false })).toBe(1);
    expect(at.sent).toEqual([]);
    expect(at.text()).toContain("Nothing was changed.");
  });

  test("without a terminal nothing is asked or sent", async () => {
    const at = io({ terminal: false });
    expect(await runLogout({ ...at.value, label: "desk", account: inAccount, leave: async () => false })).toBe(1);
    expect([at.sent, at.prompts]).toEqual([[], []]);
  });

  test("takes the PC off the account's list after the local leave, and says when that did not happen", async () => {
    const left: [string, string | null | undefined][] = [];
    const at = io({ answers: ["yes"] });
    expect(await runLogout({ ...at.value, label: "desk", account: inAccount, leave: async (account, id) => { left.push([account, id]); return at.sent.length === 1; } })).toBe(0);
    expect(left).toEqual([["acct_1", serverId]]);
    expect(at.text()).toContain("Taken off your account's list of PCs.");
    const kept = io({ answers: ["yes"] });
    expect(await runLogout({ ...kept.value, label: "desk", account: inAccount, leave: async () => false })).toBe(0);
    expect(kept.text()).toContain("Your account may still list this PC");
  });

  test("leaves the list only once the local leave went through", async () => {
    const left: string[] = [];
    for (const at of [io({ answers: ["no"] }), io({ answers: ["yes"], writeError: "log_unreadable" })]) {
      await runLogout({ ...at.value, label: "desk", account: inAccount, leave: async (account) => { left.push(account); return true; } });
    }
    expect(left).toEqual([]);
  });

  test("a PC in no account has nothing to leave", async () => {
    const at = io();
    expect(await runLogout({ ...at.value, label: "desk", account: async () => parseAccountStatusReply({ account: null, members: 0 }), leave: async () => false })).toBe(0);
    expect(at.text()).toBe("This PC is in no Ovis account.\n");
    expect(at.sent).toEqual([]);
  });

  test("a refusal and an unanswered socket are failures", async () => {
    const refused = io({ answers: ["yes"], writeError: "log_unreadable" });
    expect(await runLogout({ ...refused.value, label: "desk", account: inAccount, leave: async () => false })).toBe(1);
    expect(refused.text()).toContain("Could not leave the account: log_unreadable");
    const away = io({ answers: ["yes"], unreachable: true });
    expect(await runLogout({ ...away.value, label: "desk", account: inAccount, leave: async () => false })).toBe(1);
    expect(away.text()).toContain("recovery socket");
  });

  test("Windows is sent to the app's Revoke all", async () => {
    const at = io({ platform: "win32" });
    expect(await runLogout({ ...at.value, label: "desk", account: inAccount, leave: async () => false })).toBe(1);
    expect(at.sent).toEqual([]);
  });

  test.each([undefined, "invalid"])("refuses logout before confirmation without a valid server ID (%s)", async (server_id) => {
    const at = io({ answers: ["yes"] });
    const result = await runLogout({
      ...at.value, label: "desk",
      account: async () => parseAccountStatusReply({ account: "acct_1", members: 1, server_id }),
      leave: async () => true,
    });
    expect([at.sent, at.prompts]).toEqual([[], []]);
    expect(result).toBe(1);
    expect(at.text()).toContain("server ID");
  });

  for (const change of ["server", "account"]) test.skipIf(process.platform === "win32")(`refuses logout when the ${change} changes at the same recovery path during confirmation`, async () => {
    const pc = await pairingPc({ rows: [(await memberRow("acct_1")).row], server: { accountOpensAll: true } });
    const account = change === "server" ? "acct_1" : "acct_2";
    const replacement = await pairingPc({ rows: [(await memberRow(account)).row], server: { accountOpensAll: true } });
    try {
      const at = io();
      const send: LogoutIo["send"] = (request, timeoutSeconds) => askRecovery(pc.stateDir, request, timeoutSeconds);
      const left: string[] = [];
      const result = await runLogout({
        ...at.value, label: "desk", send,
        account: async () => parseAccountStatusReply(await send({ act: "account_status" }, 2)),
        ask: async () => {
          const { devices, accountMailbox } = replacement.app.context.services;
          const relay = (change === "server" ? replacement : pc).app.context.services.relay;
          const listener = openPcAccountSocket({ stateDir: pc.stateDir, devices, accountMailbox, relay });
          if (!listener) throw new Error("Could not replace the recovery socket");
          pc.closes.push(() => listener.stop());
          return "yes";
        },
        leave: async (name) => { left.push(name); return true; },
      });
      expect(replacement.devices.account()).toBe(account);
      expect(replacement.stored()).toHaveLength(1);
      expect(pc.stored()).toHaveLength(1);
      expect(left).toEqual([]);
      expect(result).toBe(1);
      expect(at.text()).toContain("changed");
    } finally {
      await replacement.close();
      await pc.close();
    }
  });

  for (const phase of ["confirmation", "revoke"]) test.skipIf(process.platform === "win32")(`refuses logout after another process rebinds the account during ${phase}`, async () => {
    const pc = await pairingPc({ rows: [(await memberRow("acct_1")).row], server: { accountOpensAll: true } });
    try {
      const at = io();
      const send: LogoutIo["send"] = (request, timeoutSeconds) => askRecovery(pc.stateDir, request, timeoutSeconds);
      const status = async () => parseAccountStatusReply(await send({ act: "account_status" }, 2));
      const move = (): void => {
        const changed = Bun.spawnSync([process.execPath, "-e", `
          import { PcAccountState } from "../host/account/pc-binding.ts";
          const pc = PcAccountState.open(process.argv[1]);
          pc.rebind(pc.binding().bind_id, { account: "acct_2", listing_id: "b".repeat(32), at: new Date().toISOString() });
        `, pc.stateDir], { cwd: import.meta.dir });
        expect(changed.exitCode, changed.stderr.toString()).toBe(0);
      };
      if (phase === "revoke") pc.closes.push(pc.devices.onRevokeAll(move));
      const left: string[] = [];
      const result = await runLogout({
        ...at.value, label: "desk", account: status, send,
        ask: async () => { if (phase === "confirmation") move(); return "yes"; },
        leave: async (name) => { left.push(name); return true; },
      });
      if (phase === "confirmation") expect(pc.stored()).toHaveLength(1);
      expect(left).toEqual([]);
      expect((await status())?.account).toBe("acct_2");
      expect(result).toBe(1);
      expect(at.text()).toContain("changed");
    } finally { await pc.close(); }
  });

  test.skipIf(process.platform === "win32")("a replacement PC does no proof work after the confirmed PC revoked", async () => {
    const account = "acct_1";
    const pc = await pairingPc({ rows: [(await memberRow(account)).row], server: { accountOpensAll: true } });
    const other = await pairingPc({ rows: [(await memberRow(account)).row], server: { accountOpensAll: true } });
    try {
      const { devices, relay, accountMailbox } = other.app.context.services;
      const challenges = () => other.account.requests.filter(line => line === "POST /v1/pc/challenge").length;
      const before = challenges();
      pc.closes.push(pc.devices.onRevokeAll(() => {
        const socket = openPcAccountSocket({ stateDir: pc.stateDir, devices, relay, accountMailbox });
        if (!socket) throw new Error("Could not switch the recovery socket");
        pc.closes.push(() => socket.stop());
      }));
      let out = "";
      let answered = false;
      const child = Bun.spawn([process.execPath, "apps/cli/plugin.ts", "logout"], {
        env: { PATH: process.env["PATH"], HOME: pc.stateDir, OVIS_STATE_DIR: pc.stateDir, HERDR_PLUGIN_CONFIG_DIR: pc.stateDir,
          OVIS_ACCOUNT_SERVICE_URL: "https://account.test", PORT: String(pc.app.port) },
        timeout: 6_000, killSignal: "SIGKILL",
        terminal: { cols: 80, rows: 24, data(terminal, bytes) {
          out += new TextDecoder().decode(bytes);
          if (!answered && out.includes("Type yes:")) { answered = true; terminal.write("yes\n"); }
        } },
      });
      try {
        expect(await child.exited, out).toBe(0);
        expect(pc.stored()).toHaveLength(0);
        expect(other.stored()).toHaveLength(1);
        expect(other.devices.account()).toBe(account);
        expect(challenges()).toBe(before);
        expect(out).toContain("Your account may still list this PC");
      } finally { child.terminal?.close(); }
    } finally { await other.close(); await pc.close(); }
  }, 8_000);

  for (const accountOpensAll of [true, false]) test.skipIf(process.platform === "win32")(
    `logout proves the confirmed PC and account only once (accountOpensAll=${accountOpensAll})`, async () => {
    const account = "acct_1";
    const pc = await pairingPc({ rows: [(await memberRow(account)).row], server: { accountOpensAll } });
    try {
      const server_id = pc.app.context.services.relay.currentIdentity()!.server_id;
      const proof = { act: "pc_proof", account, server_id };
      const challenges = () => pc.account.requests.filter(line => line === "POST /v1/pc/challenge").length;
      const before = challenges();
      const send = (fields: object) => askRecovery(pc.stateDir, fields);
      expect(await send(proof)).toHaveProperty("error");
      expect(await send({ act: "revoke_all", account, server_id })).toMatchObject({ revoked: 1 });
      for (const payload of [{ act: "pc_proof" }, { ...proof, server_id: "bad" }, { ...proof, server_id: "0".repeat(32) }, { ...proof, account: "acct_2" }]) {
        expect(await send(payload)).toHaveProperty("error");
      }
      expect(challenges()).toBe(before);
      expect(await send(proof)).toMatchObject({ server_id });
      expect(await send(proof)).toHaveProperty("error");
      expect(challenges()).toBe(before + 1);
    } finally { await pc.close(); }
  });

  test.skipIf(process.platform === "win32")("joining another account before proof leaves the CLI reporting only the confirmed account", async () => {
    const account = "acct_1";
    const pc = await pairingPc({ rows: [(await memberRow(account)).row], server: { accountOpensAll: true } });
    try {
      const at = io({ answers: ["yes"] });
      const send: LogoutIo["send"] = request => askRecovery(pc.stateDir, request);
      const result = await runLogout({
        ...at.value, label: "desk", send, account: async () => parseAccountStatusReply(await send({ act: "account_status" })),
        leave: async (name, server_id) => {
          pc.devices.bindByService("acct_2");
          const before = pc.account.requests.length;
          expect(await send({ act: "pc_proof", account: name, server_id })).toHaveProperty("error");
          expect(pc.account.requests).toHaveLength(before);
          return false;
        },
      });
      expect(result).toBe(0);
      expect(pc.devices.account()).toBe("acct_2");
      expect(at.text()).toContain("This PC left Ovis account acct_1. 1 device was revoked.");
      expect(at.text()).not.toContain("This PC is in no account");
    } finally { await pc.close(); }
  });

  for (const change of ["move then unlist", "other revoke"]) test.skipIf(process.platform === "win32")(
    `logout cannot use another writer's clear during revocation (${change})`, async () => {
    const account = "acct_1";
    const pc = await pairingPc({ rows: [(await memberRow(account)).row], server: { accountOpensAll: true } });
    try {
      const server_id = pc.app.context.services.relay.currentIdentity()!.server_id;
      pc.closes.push(pc.devices.onRevokeAll(() => {
        const writer = PcAccountState.open(pc.stateDir);
        if (change === "move then unlist") {
          writer.rebind(writer.binding()!.bind_id, { account: "acct_2", listing_id: "b".repeat(32), at: new Date().toISOString() });
          writer.clear("unlisted", "account");
        } else writer.clear("revoke_all", "pc");
      }));
      const reply = await askRecovery(pc.stateDir, { act: "revoke_all", account, server_id });
      expect(pc.devices.standingAccountBinding()).toBeNull();
      expect(await askRecovery(pc.stateDir, { act: "pc_proof", account, server_id })).toHaveProperty("error");
      expect(reply).toHaveProperty("error");
    } finally { await pc.close(); }
  });

  for (const next of ["acct_1", "acct_2", null]) test.skipIf(process.platform === "win32")(
    `a binding change during the challenge cancels the one-use logout proof (now ${next})`, async () => {
    const account = "acct_1";
    let duringChallenge: (() => Promise<void>) | undefined;
    const pc = await pairingPc({
      rows: [(await memberRow(account)).row], server: { accountOpensAll: true },
      accountFetch: async (request, service) => {
        const reply = await service.fetch(request);
        if (new URL(request.url).pathname === "/v1/pc/challenge") await duringChallenge?.();
        return reply;
      },
    });
    try {
      const server_id = pc.app.context.services.relay.currentIdentity()!.server_id;
      const proof = () => askRecovery(pc.stateDir, { act: "pc_proof", account, server_id });
      expect(await askRecovery(pc.stateDir, { act: "revoke_all", account, server_id })).toMatchObject({ revoked: 1 });
      let duplicate: unknown;
      duringChallenge = async () => {
        duringChallenge = undefined;
        duplicate = await proof();
        const writer = PcAccountState.open(pc.stateDir);
        writer.bindByService(next ?? "acct_2");
        if (next === null) writer.clear("unlisted", "account");
      };
      const result = await proof();
      expect(duplicate).toHaveProperty("error");
      expect(PcAccountState.open(pc.stateDir).account()).toBe(next);
      expect(result).toHaveProperty("error");
      expect(await proof()).toHaveProperty("error");
    } finally { await pc.close(); }
  });

  test.skipIf(process.platform === "win32")("refuses unguarded or incomplete revoke requests", async () => {
    const pc = await pairingPc({ rows: [(await memberRow("acct_1")).row], server: { accountOpensAll: true } });
    try {
      const id = pc.app.context.services.relay.currentIdentity()!.server_id;
      for (const fields of [{}, { account: "acct_1" }, { server_id: id }, { account: "acct_1", server_id: "invalid" }]) {
        expect(await askRecovery(pc.stateDir, { act: "revoke_all", ...fields })).toHaveProperty("error");
      }
      expect(pc.devices.account()).toBe("acct_1");
      expect(pc.stored()).toHaveLength(1);
    } finally { await pc.close(); }
  });
});

describe("leaveAccountListing", () => {
  const TARGET_ID = "a".repeat(32);
  const OTHER_ID = "b".repeat(32);

  test("uses the socket proof for the confirmed PC", async () => {
    const posted: { url: string; body: Record<string, unknown> }[] = [];
    const ok = await leaveAccountListing({
      account: "acct_1",
      service: "https://account.test",
      expectedServerId: TARGET_ID,
      proofFromSocket: async () => ({ server_id: TARGET_ID, challenge_id: "ch_1", proof: "sig_1" }),
      postLeave: async (url, body) => { posted.push({ url, body: JSON.parse(body) }); return new Response(null, { status: 204 }); },
    });
    expect(ok).toBe(true);
    expect(posted).toEqual([{
      url: `https://account.test/v1/pcs/${TARGET_ID}/leave`,
      body: { server_id: TARGET_ID, account: "acct_1", challenge_id: "ch_1", proof: "sig_1" },
    }]);
  });

  test.each([
    { server_id: OTHER_ID, challenge_id: "ch_other", proof: "sig_other" },
    { server_id: TARGET_ID, challenge_id: "ch_1" },
    { error: "Invalid recovery action" },
  ])("never posts a leave with a mismatched or unavailable proof (%j)", async (reply) => {
    const posted: string[] = [];
    const ok = await leaveAccountListing({
      account: "acct_1",
      service: "https://account.test",
      expectedServerId: TARGET_ID,
      proofFromSocket: async () => reply,
      postLeave: async (url) => { posted.push(url); return new Response(null, { status: 204 }); },
    });
    expect(ok).toBe(false);
    expect(posted).toEqual([]);
  });

  test.skipIf(process.platform === "win32")("revokes and unlists only the confirmed PC of two in the same account (#5608)", async () => {
    const account = "acct_split";
    const targetMember = await memberRow(account);
    const otherMember = await memberRow(account);
    const target = await pairingPc({ rows: [targetMember.row], server: { accountOpensAll: true } });
    const other = await pairingPc({ rows: [otherMember.row], server: { accountOpensAll: true } });
    try {
      const targetId = target.app.context.services.relay.currentIdentity()!.server_id;
      const otherId = other.app.context.services.relay.currentIdentity()!.server_id;
      expect(targetId).not.toBe(otherId);
      for (const pc of [target, other]) {
        const identity = pc.app.context.services.relay.currentIdentity()!;
        const listed = await pc.account.fetch(new Request(`https://account.test/v1/pcs/${identity.server_id}`, {
          method: "PUT",
          headers: { authorization: `Bearer ${pc.account.issueToken(account)}`, "content-type": "application/json" },
          body: JSON.stringify({ label: "PC", public_key: bytesToHex(importPublicKey(identity.public_key)), relay: "wss://relay.test" }),
        }));
        expect(listed.ok).toBe(true);
      }

      const out: string[] = [];
      const send: LogoutIo["send"] = (request, timeoutSeconds) => askRecovery(target.stateDir, request, timeoutSeconds);
      const exitCode = await runLogout({
        platform: "linux",
        label: "preview",
        terminal: true,
        out: (text) => { out.push(text); },
        ask: async () => "yes",
        send,
        account: async () => parseAccountStatusReply(await send({ act: "account_status" }, 2)),
        leave: (acct, expectedServerId) => leaveAccountListing({
          account: acct,
          service: "https://account.test",
          expectedServerId,
          proofFromSocket: () => send({ act: "pc_proof", account: acct, server_id: expectedServerId }, 15),
          postLeave: (url, body) => target.account.fetch(new Request(url, {
            method: "POST", headers: { "content-type": "application/json" }, body,
          })),
        }),
      });

      expect(exitCode).toBe(0);
      expect(out.join("")).toContain("Taken off your account's list of PCs.");
      expect(target.stored()).toHaveLength(0);
      expect(target.account.requests).toContain(`POST /v1/pcs/${targetId}/leave`);
      expect(other.devices.account()).toBe(account);
      expect(other.stored()).toHaveLength(1);
      expect(other.account.requests.filter((req) => req.includes("/leave"))).toEqual([]);
    } finally {
      await target.close();
      await other.close();
    }
  });
});

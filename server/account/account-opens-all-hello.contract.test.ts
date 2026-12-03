import { afterEach, describe, expect, test } from "bun:test";
import { OVIS_ACCOUNT_OPENS_ALL } from "../../shared/account-devices-api.ts";
import { withEnv } from "../../shared/fs-test-helpers.ts";
import { ACCOUNT_FEATURE, ACCOUNT_OPENS_ALL_FEATURE, FrameType } from "../../shared/relay-mux.ts";
import { relayConnection, relayFixture } from "../relay/test-helpers.ts";

const fixtures: ReturnType<typeof relayFixture>[] = [];
afterEach(() => { for (const fixture of fixtures.splice(0)) fixture.close(); });

const welcomeFeatures = (flag: string | undefined, offered: readonly string[]) =>
  withEnv({ [OVIS_ACCOUNT_OPENS_ALL]: flag }, async () => {
    const f = relayFixture(false, { accountOpensAll: undefined });
    if (flag !== "0") f.app.context.services.devices.bindByService("acct_hello");
    fixtures.push(f);
    const link = await relayConnection(f);
    link.mux.sendSession({ type: FrameType.HELLO, flags: 0, stream_id: 0, payload: { protocol: "ovis-mux", versions: [1], features: [...offered], required_features: [] } });
    return await new Promise<string[]>(resolve => { link.onFrame = frame => { if (frame.type === FrameType.WELCOME) resolve([...frame.payload.features]); }; });
  });

describe("S2-25 the account-opens-all mux feature (S25)", () => {
  test.each([
    ["a PC with OVIS_ACCOUNT_OPENS_ALL=1 selects the feature for an app that offers it", "1", [ACCOUNT_FEATURE, ACCOUNT_OPENS_ALL_FEATURE], [ACCOUNT_FEATURE, ACCOUNT_OPENS_ALL_FEATURE]],
    ["a PC selects the feature by default for an app that offers it", undefined, [ACCOUNT_FEATURE, ACCOUNT_OPENS_ALL_FEATURE], [ACCOUNT_FEATURE, ACCOUNT_OPENS_ALL_FEATURE]],
    ["an old app's hello selects only today's features", "1", [ACCOUNT_FEATURE], [ACCOUNT_FEATURE]],
    ["a PC with the flag off selects only today's features", "0", [ACCOUNT_FEATURE, ACCOUNT_OPENS_ALL_FEATURE], [ACCOUNT_FEATURE]],
  ] as const)("S25: %s", async (_title, flag, offered, expected) => {
    expect(await welcomeFeatures(flag, offered)).toEqual([...expected]);
  });
});

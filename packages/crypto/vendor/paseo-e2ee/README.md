# Paseo endpoint encryption (Ovis fork)

Source: https://github.com/getpaseo/paseo
Forked at commit: `1aef1ec6625f2c32cbd62cfbeb02cffb43a275d2` (`packages/relay/src/`, `LICENSE`,
`packages/relay/tsconfig.json`), under Apache-2.0. `LICENSE` is upstream's, unchanged.

Ovis changes these files in place; nothing re-vendors over them. The table lists every file with
its SHA-256 at the upstream commit, and in the last column either `identical` (byte-identical to
upstream) or the SHA-256 of Ovis's changed file. Any edit to a file here must update its row, and every
modified file starts with a notice saying what Ovis changed (Apache-2.0 section 4(b)).
`packages/mux/relay-e2ee.spike.test.ts` holds the files to the table and runs the Noise NK
reference vectors against them.

Ovis removed upstream's `encrypted-channel.ts` (SHA-256
`2b0d31520917d24993644fc30f065be4d46d3517475f8821388a2263ced3e6a6`), the legacy box channel with no
replay protection, and with it the legacy mode and tweetnacl: `crypto.ts` makes its key pairs with
`@noble/curves`, and `secure-channel.ts` refuses a peer that offers only legacy.

`tsconfig.json` keeps upstream's compiler policy, with rootDir/include/exclude adapted to the
flattened layout and composite enabled so the root project consumes declarations instead of
applying its stricter indexing policy.

| File | Upstream SHA-256 | Ovis |
| --- | --- | --- |
| `e2ee.ts` | `70504448f5e6f685dba572a31d2fa5e87cd7dbd88a2bcba797fb13c6409475f2` | `716af756b7e69b5dc62b8f882a1fe94e7f00eac4282c65f374582f1ff6512fdb` |
| `secure-channel.ts` | `82baf0c15de951ec574329a61115d87c848ed98dff09b320395f9d9087074ae7` | `b0f693f2a9553eb24fcad5d515902bb65a9928632d4ca4d9d7a0e08165d7c675` |
| `protected-records.ts` | `4405226de9f052df471370c79a5bae89b7d6040eafcff740f7a4689f2c63bdd7` | `5956f6f74c1385af32c6019a067a46d453482023f4e6d4626ee2368cc8f7fbbd` |
| `crypto.ts` | `309d5cb94ceb236ced93a188d0a0bc3b42a0e347815b4dbe6679374d810db845` | `c4cc3d7e0d837165c48e12acfe2893b98aef9ab6f56339aa7788bdca9bec0cb8` |
| `base64.ts` | `74d69461af9727aa3fb70b37ee50ae54e467e1eebf26fb0356453557094137e7` | identical |
| `noise/index.ts` | `24faa17b926bf7b994ce4370f3d36d15f95c135c32fb479fc38f00e62c5f858e` | `a74d562f232c376451333520d8f0222c1e311cf35514d8e587705b1f678be6a4` |
| `noise/cipher-state.ts` | `51283ef7f08e427f5bd5c28e3168e61e2f32e57c479af80d9cfe3d1340357aaf` | `9f0fa784e6e80b9088aad2bff937965838bb5c71b578eac808e4b0b23a554891` |
| `noise/symmetric-state.ts` | `a3ae574c7667c44ba9bb784dd2313d705c507ef8ab741e7f111560939126b4c6` | `7bbb0907fa9fe2fc86c07bbc2f6647f93b21322ac1c075c636331eb809e0db3e` |
| `noise/fixtures/nk-25519-chachapoly-sha256.json` | `83d375592fa04ac47fc933ccad71974a397002c04b9ac6ae360db0921343d1d5` | identical |
| `LICENSE` | `79d5aedce6aa0adc547336dc1bd34c5cc9308ba110fac7079ed97515ee573ad3` | identical |
| `tsconfig.json` | `271485987e3e084f335fc53d0c69960b43769e0e1a8e414c070f23de997b1a79` | `fc04243462452f75ddf4c1801e0bc50b2e3aa13c1e41c5595ea781d76ae1034b` |

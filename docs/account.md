# Linking devices with an account

Sign in to your Ovis account (GitHub, Google or Apple) on a device, and that device opens every PC of
the account. The account sign-in is the gate. **Settings → PCs & devices → Manage account → Devices** lists
the account's devices. **Disconnect** removes a device's account key from all of them.

This page is the contract between the PC (`apps/host/account/`), the apps and the account service. The
shared code is [`packages/crypto/account-records.ts`](../packages/crypto/account-records.ts); tests use the in-memory
service in [`packages/mux/account-service-fake.ts`](../packages/mux/account-service-fake.ts). The steps for people
are in [the guide](guide.md#through-an-account).

Nothing here changes how a device signs in to a PC: `AUTH` (`device-key`) and the mux frames stay as
they are ([Ovis Mux v1](relay.md#ovis-mux-v1)).

## How it works

- **A device joins by signing in.** Each signed-in app holds an account key and registers it with the
  account service. The service lists a key as eligible when it hasn't been removed and that device's
  own sign-in is still live.
- **A PC follows the account's list.** A PC in an account reads the service's snapshot of the account's
  devices and lets in every eligible key, on every PC of the account, with nothing to approve. One
  thing stands above that snapshot: a key revoked on a PC itself stays out of that PC until it pairs there
  again. A new PC opens right away: there's no waiting day and nothing to press. A
  device still finishing a pairing by code is let in once its link arrives.
- **A PC that hasn't read your sign-in yet.** A PC reads the account again when it refuses a key it
  doesn't know, at most once every 4 seconds for all such keys together. The app waits and tries its
  account key again, up to five times about a minute apart, and then says the PC hasn't added this
  device yet. It never falls back to a join that needs the PC's QR code.
- **An account device has a paired device's rights.** On a PC, a device that came in through the
  account can do exactly what a device paired by QR or code can do there, no more and no less.
- **Disconnect is the one control.** Disconnecting a device in Manage account retires its key at the service. The
  app uses existing PC connections to ask those PCs to read the account again. From My PCs or a PC
  page — in a browser, a phone app, or the Electron desktop app — it also tries short-lived connections to other account
  PCs it can open automatically, including PCs folded in the sidebar. Each PC closes the key's sessions
  (`auth_revoked`) when its own snapshot shows the removal. An online PC the app cannot reach
  checks every five minutes; an offline PC checks when it comes back. Independent pairings stay.
  A device may disconnect any other device of the account, older or newer.
- **Local controls still work.** **Revoke** and **Revoke all** on a PC's own device list act on that PC
  only, as they always did. On a PC, a device of the account may revoke another device of the same
  account in any order.
- **Every client opens other account PCs directly.** Browsers, phone apps, and the Electron desktop
  app all use the same client-direct path (`OtherPcs` and `RelayTransport`,
  [`apps/web/src/lib/account/browserPcs.ts`](../apps/web/src/lib/account/browserPcs.ts) and
  [`apps/web/src/lib/relay/otherPcs.ts`](../apps/web/src/lib/relay/otherPcs.ts)) to open other PCs of
  the account directly over the relay using the client's registered sign-in key, without proxying
  through the local host. That works even when this PC's own relay is off or not yet in the account.

## Your devices

**Settings → PCs & devices → Manage account → Devices** shows every device registered to the account: its name, platform,
when it signed in, and whether it's this device. **Disconnect** on a row removes that device from the
account, and its sessions close on every PC of the account. A removed device can come back only by
signing in again.

Signing out on a device ends its sign-in, so the service stops listing its key and the account's PCs
stop letting it in.

## Adding a PC

<a id="adding-a-pc-of-your-account"></a>

A PC joins the account with one press of **Add this PC to my account** on its own page, while that
page is signed in to the account. The PC reads its relay identity (`GET /api/relay`), proves its
relay key to the account service (`POST /api/account/pc-proof`), the service lists it, and once
admitted (`POST /api/account/one-press`), the account's devices open it from then on. From a
terminal, `ovis login` (or `ovis add`) does the same.

In a browser, in a phone app, or in the Electron desktop app, expand another account PC in the
sidebar to open it directly over the relay with the client's registered sign-in key (`OtherPcs` /
`RelayTransport`). The client checks the directory's `server_public_key` against the PC's
`server_id`, connects directly to that PC over its relay (with global fallback to `relay.ovis.sh`),
and that PC decides what this device may do. The page keeps at most three such sessions open at
once; folding an unused PC releases its session after two minutes (`FOLD_CLOSE_MS`); hiding the
page closes them; and signing out drops the client's trees. A PC that the host already reaches over
SSH or by HTTPS Address keeps its host route ([remote-pcs.md](remote-pcs.md)).

### Adding a PC over SSH

A PC that's already in the account can add another over SSH (**PCs & devices → Add a connection →
SSH**). The new PC is set up over SSH, then takes its admission into this PC's account
(`POST /api/account/ssh-add`). The account comes from this PC's own binding, never from the request.

## Pairing without an account

Local pairing is separate and unchanged: scan the PC's QR code or paste its `#offer=` pairing link
(carrying a six-digit one-time code). A device paired this way is in that PC's own device list
(`devices.json`) and in no account. It reaches only that PC, and **Revoke** there removes it. See
[relay.md](relay.md#who-gets-in).

## What protects the connection

- **End-to-end encryption.** Every session through the relay is a Noise channel bound to the PC's
  relay key. The relay carries bytes it can't read ([relay.md](relay.md)).
- **PC identity and server proof.** A PC's `server_id` derives from its relay key, and the PC proves
  that key to the account service and to devices before anything trusts it.
- **Relay pass.** The relay serves a PC only with a pass the account service gave it
  ([relay.md](relay.md#relay-pass)).

## What this does not protect against

- **A stolen signed-in device** gets into every PC of the account until it's disconnected in Manage account.
  Nothing freezes it in the meantime.
- **The account service decides who is in the account.** A PC lets in what the service lists. Whoever
  can sign in to the account (a phished GitHub device code, a stolen Google session) can add a device.
- **A PC that was off or asleep** admits the devices of its last snapshot before it reads a fresh one. A
  device removed meanwhile can get in until that read, usually a few seconds: the PC reads when it
  starts and when its relay connection is back after a loss, and a read the account service did not
  answer is made again after about 2 seconds, then 4, 8 and so on, up to the five-minute check.
- **A coding agent on the desktop app's machine** can use the window's sign-in, just as a browser on
  that machine signed in to app.ovis.sh could.

## Compatibility with older apps and PCs

<a id="turning-step-2-off"></a>

Older apps and older PCs still work together with new ones. An older PC may show a waiting line on
the new app until it's updated, and the app retries by itself. A local **Revoke** made by an older
release is kept.

- **Another device can approve a new one, if you like.** Earlier releases allowed an account member
  to approve a new device via numeric comparison (recorded on `DevicePairedEvent.approved_by`).
  Current releases admit devices directly through account sign-in or QR/link pairing; the optional
  `approved_by` wire field remains only for older peers.

## PC API

All under `/api/account/`, JSON, `cache-control: no-store`. Every route needs drive access, through the
relay too. Mutations need the app's mutation guard. Routes marked "own window" answer 403
`owner_only` through the relay.

| route | what it does |
|---|---|
| `GET /api/account/status` | `{ "account", "members", … }`: the account this PC is in (`null` for none), and `mailbox` (`last_pull_at`, `error`). `?fresh=1` pulls the mailbox first. Disconnect adds `reason=disconnect`: nearby hints share a later read and may wait up to four seconds for its slot. Enrollment does not wait for that slot. A PC passes this read on to a remote SSH or address PC it holds at `GET /api/machines/<id>/account/status`, never for a device that only watches, and with `fresh=1` only beside `reason=disconnect` (it drops `fresh` otherwise). `waiting_for_add` is true while this PC's own window or CLI waits for an Add |
| `POST /api/account/one-press` | own window. `{ "account" }`: takes the account service's admission of this PC into `account` (one press, `ovis login` / `ovis add`) |
| `POST /api/account/ssh-add` | own window. `{ "job_id", "server_id" }`: has the PC reached over SSH take its admission into this PC's account |
| `POST /api/account/pc-proof` | own window. `{}` → `{ "server_id", "challenge_id", "proof" }`: a fresh proof sent with `PUT /v1/pcs/{server_id}`; it lapses after a minute |
| `POST /api/account/relay-account` | `{ "account", "provider"? }`: the account this PC asks its relay pass under before it has members. Grants nothing by itself |
| `GET` / `POST /api/account/move` | own window: moves this PC to the account the window is signed in to (`stage`: `prepare`, `cancel`, or none to finish) |
| `POST /api/account/link` | `{ "record": <link> }`: a device's own session moves its row to its account key |
| `POST /api/account/records` | `{ "records": [<remove>, …] }`: signed removes handed over directly, each with its own outcome |
| `POST /api/account/enroll` | `{ "account", "records" }`: a linked account device hands over signed records in order, at most 512 |

The PC's own device list stays under `/api/devices` (pairing, **Revoke**, **Revoke all**) in
[`apps/host/services/access/devices.ts`](../apps/host/services/access/devices.ts).

## Account service API

The service the apps and PCs call; a self-hosted install can point both at its own. Clients send
`Authorization: Bearer <access_token>`. A PC never signs in: it proves its relay key instead. JSON
bodies, errors as `{ "error": { "code", "message" } }`.

### Signing in

OAuth's authorization code flow with PKCE (`S256` only):

1. `GET /v1/signin/{github|google|apple}?redirect_uri&state&code_challenge&code_challenge_method=S256`
   sends the browser to the provider and back to `redirect_uri` with `code` and `state`. The code is
   good once, for 60 seconds.
2. `POST /v1/token` `{ "grant_type": "authorization_code", "code", "code_verifier", "redirect_uri" }`
   answers `{ "access_token", "refresh_token", "expires_in", "account", "provider" }`.
3. `POST /v1/token` `{ "grant_type": "refresh_token", "refresh_token" }` answers the same. Refresh
   tokens rotate; reusing one ends its whole sign-in.

<a id="sign-in-methods"></a>A first sign-in makes the account, or joins the account that already has
its verified email. `GET /v1/session` answers `{ "account", "own_sign_in", "signed_in_at" }`;
`POST /v1/signout` and `POST /v1/signout/all` end one sign-in or all of them. `GET /v1/identities`,
`POST /v1/identities/link` and `DELETE /v1/identities/{provider}` manage the sign-in methods, and
`DELETE /v1/account` deletes the account.

### Devices

| request | body | answer |
|---|---|---|
| `GET /v1/devices` | | `{ "devices": [{ "no", "key", "label"?, "registered_at", "signed_in", "removed", "current"? }] }` |
| `POST /v1/devices/remove` | `{ "record": <signed remove> }` | `{ "id" }`: retires the key; the PCs of the account drop it with their next snapshot. A block record is refused 400 `record_invalid` |

### PCs

| request | body | answer |
|---|---|---|
| `GET /v1/pcs` | | `{ "pcs": [{ "server_id", "label", "public_key", "relay", "added_at", "last_seen_at" }] }` |
| `PUT /v1/pcs/{server_id}` | `{ "label", "public_key", "relay", "challenge_id"?, "proof"? }` | `{ "pc" }`: lists or renames a PC in the directory |
| `DELETE /v1/pcs/{server_id}` | | removes the PC from the account's directory |
| `POST /v1/pcs/{server_id}/admit` | `{ "key_proof"? }` | `{ "account", "admitted_at" }`: admits a PC into the account (one press) |
| `POST /v1/admissions` | `{ "server_id", "label", "key", "os"?, "quiet"? }` | `{ "id" }`: says a signed-in device waits at that PC with its account key |

### The PC, by server proof

| request | answer |
|---|---|
| `POST /v1/pc/challenge` `{ "server_id", "public_key" }` | `{ "challenge_id", "frame" }`, signed by the PC's relay key in the calls below |
| `POST /v1/pc/snapshot` | the account's eligible device keys; the PC admits exactly these |
| `POST /v1/pc/admission` / `POST /v1/pc/complete` | takes and confirms the PC's one-press admission |
| `POST /v1/pc/mailbox` | `{ "records", "more" }`: signed removes addressed to this PC |
| `POST /v1/pc/relay-pass` | the pass the relay asks for |

### Push (the doorbell)

`GET /v1/push/key`, `PUT /v1/push` and `DELETE /v1/push` hold a device's web push subscription. The
service no longer rings when a device signs in.

## What a device remembers of its PCs

The app keeps, per account, a record of the PCs it has opened: by PC relay key, with `since`, `last`
and `how` (`paired`, `added`, `ssh`, `window` or `none`). It lives in the browser's storage under
`ovis:seen-pcs:<account>` (the newest 256 PCs) and survives sign-out. The code is
[`apps/web/src/lib/account/seenPcs.ts`](../apps/web/src/lib/account/seenPcs.ts). This history is for display: deleting it
does not make an account key new to a PC.

### What decides how a PC opens

The account service and the PC's roster report membership and trust. The browser's account store
(`ovis-account`) and pairing store (`ovis-relay`) hold this device's keys and decisions. With those
unchanged, deleting local storage and session storage does not change which PC a launch opens, which
key its page tries, or whether a declined sidebar link is requested again.

A tab can forget that it already launched if its navigation storage is cleared. That can change **whether** a later bare `/` visit launches, not which PCs are eligible or how they open. The list address itself needs no stored flag.

| Browser key | Current behavior |
| --- | --- |
| `ovis-last-pc` | The account store remembers the last successfully opened PC. This orders eligible candidates; it cannot make an unfinished pairing eligible. The old hint is ignored. |
| `ovis-launched` | Navigation only: the first bare `/` visit in a tab may launch a PC, by its saved pairing, the account key or a join request alike. Another bare visit in that tab launches none, by any of them: an account PC no longer reopens on a later `/` (0.5.10's #16 (13) rule is replaced), nor when another tab signs in while the list is open; its row still opens it. My PCs uses `/#my-pcs`; reload, Back and Forward load the page their address names, and the list opens no PC, independently of storage. The marker selects no PC or key; an unreadable one launches nothing. (`ovis-front-chosen` is no longer read.) |
| `ovis-launched-pc`, `ovis-launch-account`, `ovis-launch-tried` | The navigation to the PC and the return to the list carry the current launch's target and exclusions. A single-use account-store ticket claims that trip; a duplicated tab cannot replay the same open or resume. |
| `ovis-launch-join` | An automatic join request is conveyed only by the one-use offer handoff. The bare join entry keeps a restriction: reloading it is not a press to open by account key. An old entry's restriction is imported, not its consent. |
| `ovis-confirmed-pc`, `ovis-pairing-return` | A short-lived, one-use account-store handoff (`pairing_handoffs`) binds the confirmation and return target to the **exact offer digest** and the sign-in that confirmed it. Only a reference crosses in history state, not in a shareable URL. Old positive marks do not authorize pairing. |
| `ovis-device-only-pc`, `ovis-confirmed-sign-in` | An interrupted pairing resumes under its confirmed identity only. When the PC admits a pairing, the same transaction saves its confirmation on that pairing row: a consent ID bound to the exact offer digest and the named account/sign-in, or device-only, never tokens. Every new pairing replaces that confirmation. A missing or changed identity falls back to the device key. An older build's unfinished choice resumes device-only. |
| `ovis:seen-pcs:*`, `ovis-unseen-retry:*` | A successful authenticated session records the peer key under its account. A refusal checks that fact across sign-outs. At startup, and again for the refusing account before classifying a bare refusal, the shell merges older session history. A session recorded later by an old tab can suppress retry and rejoin; it grants no access. Spending the one delayed retry is an account-store transaction for the sign-in and PC, shared across tabs. |
| `ovis-account-pcs`, `ovis-removed-pcs` | Display only: remembered names, removal badges and dismissed offline placeholders. A dismissal does not hide a current account row or delete a pairing. |
| `ovis-account-pc-retry:*`, `ovis-pc-check-at`, `ovis-pc-check-cursor`, `ovis-pc-check-returned` | Throttle and rotate background checks. A launch checks its candidates; a timestamp, cursor or check result is not an admission. |
| `ovis-pc-found:*`, `ovis-pc-open-failed:*` | Display only: what a check or an open on another page or tab of this browser last found of each PC, said by a list that loads within the check minute, for 15 minutes: a check's finding on the same key and relay only, what an open session found on any. Whether a tree opens by itself reads the page's own checks and opens, never these; a launch, and a PC page moving by itself after its own PC went away, read a kept failed open only to skip that PC; Check again on such a row opens the PC on this page. They go with the account's PCs at sign-out. |

This is an opening rule, **not** a promise that all browser data is disposable. The Add-this-PC
waiting screen (`ovis-add-pc-waiting`), an Add pressed before reauthentication (`ovis:confirm-pc`),
and the Back destination of an Add sheet (`ovis-add-pc-from`) belong to explicit account-management
or navigation workflows. Losing one can require another press; none supplies a key for opening a PC.
Reload guards and old version observations concern shell updates. The remaining keys for appearance,
row order, notices, pane selection, drafts, queued input, notification settings and usage are UI or
user data, not inputs to PC admission. Keys migrated from an older namespace follow the destination
key's rule.

## Code

- [`packages/crypto/account-records.ts`](../packages/crypto/account-records.ts): record types, signing and verification.
- [`packages/mux/account-service-fake.ts`](../packages/mux/account-service-fake.ts): the account service in memory,
  for tests.

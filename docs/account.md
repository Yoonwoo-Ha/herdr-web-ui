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
  devices and lets in every eligible key, on every PC of the account, with nothing to approve. That
  snapshot is the only gate. A new PC opens right away: there's no waiting day and nothing to press. A
  device still finishing a pairing by code is let in once its link arrives.
- **A PC that hasn't read your sign-in yet.** A PC reads the account again when it refuses a key it
  doesn't know, at most once every 4 seconds for all such keys together. The app waits and tries its
  account key again, up to five times about a minute apart, and then says the PC hasn't added this
  device yet. It never falls back to a join that needs the PC's QR code. A PC whose add to the account
  never finished is added by number pairing instead.
- **An account device has a paired device's rights.** On a PC, a device that came in through the
  account can do exactly what a device paired by QR or code can do there, no more and no less.
- **Another device can approve a new one, if you like.** When a new device pairs with a PC by QR or
  code and waits, any device that may already pair new devices on that PC can approve it from
  wherever it is: the PC lists three numbers, and you pick the one the new device shows. A wrong pick
  turns the new device away, and **Not now** only hides the prompt on that device. The PC's own screen and
  `ovis approve` work as before. This is optional, never a gate: an account sign-in still opens every
  PC with no approval.
- **Disconnect is the one control.** Disconnecting a device in Manage account retires its key at the service. The
  app uses existing PC connections to ask those PCs to read the account again. From My PCs or a PC
  page, in the hosted app or a phone app, it also tries short-lived connections to other account
  PCs it can open automatically, including PCs folded in the sidebar. Each PC closes the key's sessions
  (`auth_revoked`) when its own snapshot shows the removal. An online PC the app cannot reach
  checks every five minutes; an offline PC checks when it comes back. Independent pairings stay.
  A device may disconnect any other device of the account, older or newer.
- **Local controls still work.** **Revoke** and **Revoke all** on a PC's own device list act on that PC
  only, as they always did. On a PC, a device of the account may revoke another device of the same
  account in any order.
- **The desktop app opens a saved relay pairing immediately.** It does not wait for the account.
  The window rereads the account directory (up to eight seconds) only if the PC refuses the saved
  key (`auth_failed`, `auth_revoked`, `held`, `not_listed`, or `admission`).
  If the fresh listing allows this sign-in key to open the confirmed PC, the window tries its key
  once. Only the window sees the resulting tunnel; the pairing stays saved. For `held`, `not_listed`, and
  `admission`, the saved pairing keeps retrying. Once it reconnects, the window's temporary
  tunnel closes. A failed read, an older PC without
  account-key support, or a rejected key leaves the original pairing error visible. An unreachable
  PC never triggers this fallback.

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
page is signed in to the account. The PC proves its relay key to the account service, the service
lists it, and the account's devices open it from then on. From a terminal, `ovis add` does the same.

On a PC's own web page, expand another PC in the sidebar to open it with the browser's registered
sign-in key. The browser checks the directory key against the PC's ID. It connects to the PC over
the relay, and that PC decides what this device may do. The page keeps at most three such sessions
open. Folding an unused PC releases its session after two minutes. Hiding the page closes them,
and a sign-out drops the browser's trees. A PC that the host already controls keeps its route.
An existing shared view-only connection stays saved and the browser's own tree takes its place
in the list while available.

A device-code sign-in cannot register an account-wide device key. On a PC's page, choosing a PC
that needs approval starts a six-digit comparison in its sidebar row. On a saved view-only row,
the key button starts the comparison and the PC name still folds the workspaces. Loading the
directory and restoring a fold never request approval.

The browser checks the signed-in account and the completed listing, generates a non-extractable
key for this PC and posts its public key as an ordinary admission. The destination PC must approve
the comparison, on its screen or with `ovis approve`. The browser checks the listing and sign-in
again before saving the pairing. It opens its own relay session in the current tab with the role
the destination grants. A refusal or cancellation leaves the saved host link as it was.

The browser keeps those keys under `browser_pairs` in its account store for the current sign-in
only. Signing out or replacing the sign-in clears them and closes the browser connections in
other windows of the same site. If a PC revokes the browser, its row offers **Request access**
again once the PC reports the revocation. Other PCs keep their approvals.

The destination records a local pairing when the owner approves. If the browser cancels or cannot
save the key after that point, the owner can remove the unused entry on the destination in
**Settings → PCs & devices**. A new request requires a fresh comparison. The host keeps its
existing permissions.

**Add to this PC** in earlier versions saved a [view-only connection](remote-pcs.md) on the PC serving the page.
Servers with `OVIS_SIDEBAR_AUTO_LINK_ACCOUNT_PCS=1` still use this form of automatic linking.
For example, if you open your workstation's page in a laptop browser and add a Mac, the
workstation can now show the Mac's sessions. The green dot means the Mac answered a check.
The sidebar shows a failed connection's reason below the Mac's name.

The workstation makes a key. Its page posts an admission for that key under the account's sign-in.
The workstation proves its relay identity to the Mac (`pair-intent-pc-vouched` with `pair-pc-proof`).
The Mac checks the proof, a fresh admission, its own account listing and whether an account device
can still drive it. A device signed in through the account counts even if it never paired locally.
This check grants no right to approve another device or issue a pairing code. The sidebar's optional
automatic add uses the same checks.

The Mac lists the workstation under the name it gives itself. The connection ends when the account
stops listing the Mac or its account link is cleared. Moving the Mac to another account carries this
row along with its other rows. Revoke, Revoke all and a removed key still keep the workstation out.

### Adding a PC over SSH

A PC that's already in the account can add another over SSH (**PCs & devices → Add a connection →
SSH**). The new PC is set up over SSH, then takes its admission into this PC's account
(`POST /api/account/ssh-add`). The account comes from this PC's own binding, never from the request.

## Pairing without an account

Local pairing is separate and unchanged: scan the PC's QR code, type its pairing code, or compare
digits. A device paired this way is in that PC's own device list (`devices.json`) and in no account.
It reaches only that PC, and **Revoke** there removes it. See [relay.md](relay.md#who-gets-in).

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
- **A PC that was off** admits the devices of its last snapshot when it starts, before it reads a fresh
  one. A device removed meanwhile can get in until that read, usually a few seconds.
- **A coding agent on the desktop app's machine** can use the window's sign-in, just as a browser on
  that machine signed in to app.ovis.sh could.

## Compatibility with older apps and PCs

<a id="turning-step-2-off"></a>

Older apps and older PCs still work together with new ones. An older PC may show a waiting line on
the new app until it's updated, and the app retries by itself. Once #5327 is in a release, a PC
ignores the files older releases kept for blocks, holds and approvals, and removes them at start.
A local **Revoke** made by an older release is kept.

## PC API

All under `/api/account/`, JSON, `cache-control: no-store`. Every route needs drive access, through the
relay too. Mutations need the app's mutation guard. Routes marked "own window" answer 403
`owner_only` through the relay.

| route | what it does |
|---|---|
| `GET /api/account/status` | `{ "account", "members", … }`: the account this PC is in (`null` for none), and `mailbox` (`last_pull_at`, `error`). `?fresh=1` pulls the mailbox first. Disconnect adds `reason=disconnect`: nearby hints share a later read and may wait up to four seconds for its slot. Enrollment does not wait for that slot. A PC passes this read on to a PC it holds at `GET /api/machines/<id>/account/status`, never for a device that only watches, and with `fresh=1` only beside `reason=disconnect` (it drops `fresh` otherwise): that is how a Disconnect in the desktop app reaches its other PCs at once. `waiting_for_add` is true while this PC's own window or CLI waits for an Add |
| `POST /api/account/one-press` | own window. `{ "account" }`: takes the account service's admission of this PC into `account` (one press, `ovis add`) |
| `POST /api/account/ssh-add` | own window. `{ "job_id", "server_id" }`: has the PC reached over SSH take its admission into this PC's account |
| `POST /api/account/pc-proof` | own window. `{}` → `{ "server_id", "challenge_id", "proof" }`: a fresh proof sent with `PUT /v1/pcs/{server_id}`; it lapses after a minute |
| `POST /api/account/relay-account` | `{ "account", "provider"? }`: the account this PC asks its relay pass under before it has members. Grants nothing by itself |
| `GET` / `POST /api/account/move` | own window: moves this PC to the account the window is signed in to (`stage`: `prepare`, `cancel`, or none to finish) |
| `GET /api/account/introduction` | retired: answers 404 `introduction_none`. Kept so older apps get an answer |
| `POST /api/account/link` | `{ "record": <link> }`: a device's own session moves its row to its account key |
| `POST /api/account/records` | `{ "records": [<remove>, …] }`: signed removes handed over directly, each with its own outcome. A `block` from an older app is answered with a receipt and changes nothing |
| `POST /api/account/introduce` | retired: checks the caller and the device's row as before (403 `account_required`, 404 `introduction_unknown_key`), then answers an inert 204. Kept for older apps |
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
| `POST /v1/admissions` | `{ "server_id", "label", "key" }` | `{ "id" }`: admits a PC into the account (one press) |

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
| `ovis-add-pc-sheet`, `ovis-typed-join`, `ovis-typed-code`, `ovis-confirmed-pc`, `ovis-pairing-return` | A short-lived, one-use account-store handoff binds the sheet, comparison mode and preceding action to the **exact offer digest** and the sign-in that confirmed it. Only a reference crosses in history state, not in a shareable URL. Old positive marks do not authorize pairing. |
| `ovis-device-only-pc`, `ovis-confirmed-sign-in` | An interrupted pairing resumes under its confirmed identity only. When the PC admits a pairing, the same transaction saves its confirmation on that pairing row: a consent ID bound to the exact offer digest and the named account/sign-in, or device-only, never tokens. Every new pairing replaces that confirmation; a sheet join without one clears the previous admission’s choice. A missing or changed identity falls back to the device key. An older build's unfinished choice resumes device-only. |
| `ovis:seen-pcs:*`, `ovis-unseen-retry:*` | A successful authenticated session records the peer key under its account. A refusal checks that fact across sign-outs. At startup, and again for the refusing account before classifying a bare refusal, the shell merges older session history. A session recorded later by an old tab can suppress retry and rejoin; it grants no access. Spending the one delayed retry is an account-store transaction for the sign-in and PC, shared across tabs. |
| `ovis:declined-pc:*` | A denial is a decision, not a cache. The account store keeps it by account, asking PC, target and listing. Old denials are imported before linking is enabled; an unreadable decision store disables auto-link but leaves manual Add available. |
| `ovis-relay-hint:*` | An eligible regional hint goes with the saved pairing, not a prior tab. It cannot replace authenticated relays or redirect a self-hosted pairing. |
| `ovis-account-pcs`, `ovis-removed-pcs` | Display only: remembered names, removal badges and dismissed offline placeholders. A dismissal does not hide a current account row or delete a pairing. |
| `ovis-account-pc-retry:*`, `ovis-pc-check-at`, `ovis-pc-check-cursor`, `ovis-pc-check-returned` | Throttle and rotate background checks. A launch checks its candidates; a timestamp, cursor or check result is not an admission. |
| `ovis-pc-found:*`, `ovis-pc-open-failed:*` | Display only: what a check or an open on another page or tab of this browser last found of each PC, said by a list that loads within the check minute, for 15 minutes: a check's finding on the same key and relay only, what an open session found on any. A relay hint and whether a tree opens by itself read the page's own checks and opens, never these; a launch, and a PC page moving by itself after its own PC went away, read a kept failed open only to skip that PC; Check again on such a row opens the PC on this page. They go with the account's PCs at sign-out. |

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

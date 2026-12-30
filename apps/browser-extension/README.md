# Ovis's extension for Chrome

It connects a person's own Chrome to their own Ovis. Agents that run on the PC with that Ovis can then open web pages in a
window of their own in that Chrome, signed in as the person is there, once the person has said yes to it in Ovis.

You can connect desktop Chrome 145 or later on Windows, macOS and Linux. This works only after you pair the
extension. Each agent conversation still needs your approval, until you answer **Yes, always**. Set
`OVIS_OWN_CHROME_EXTENSION=0` on the host to disable this connection method. The separate connection over SSH
remains available on macOS and Linux.

## Try it

1. From the Ovis source checkout, run `bun install --frozen-lockfile` and `bun run build:extension` to create `dist-extension/`. You can also unpack a trusted Ovis extension ZIP into a new folder.
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**, press **Load unpacked** and choose that folder.
3. Start Ovis and open it in the same Chrome at its address in your own network
   (`localhost`, a private address, or its name in Tailscale).
4. Go to **Settings → Browser → My browsers → Connect → Connect this Chrome**, and press the extension's button while that page
   is open. Where both show the same code, press **Connect** there.

One that was loaded so does not update itself: build it again, and press the round arrow at it on `chrome://extensions`.

## What it holds back by itself

The gate between an agent and the browser is in the extension, not in the server
([packages/browser/gate.ts](../../packages/browser/gate.ts)). It holds also where somebody has broken into that server:

- An agent reaches only the tabs that Ovis opened, and the windows that these open. Of the tabs that the person has open
  themselves it is told the title and the address, and it may have Ovis open a copy of one, in which it works. The tab itself is
  neither read nor touched. For that it stands behind its copy for some hundredths of a second, until the copy is in Ovis's window.
- Cookies, other storage, files of that computer and the DevTools Protocol as a whole are not handed out. The server names
  what it wants of a short list, and a script by its name: the extension runs its own text of each, and takes no code from
  anybody.
- Ovis itself is refused, at its own site and on any PC of the person's: they are signed in there, and an agent could say yes to
  itself. A page from a private network is asked whether it is an Ovis before anything of it is told, and each page of an Ovis is
  known by its head, whatever its address. All else that this Chrome reaches is open to an agent that was let in, also a site of
  a company or a server on that computer.
- It is connected only to an Ovis that answers from the person's own network ([near.ts](near.ts)). From then on it goes by the
  key of that Ovis: whoever else answers at its address is told nothing.
- Away from that network it comes back over Ovis's relay, where the PC has one on. What goes through is encrypted from the
  extension to the PC, and the relay has no key for it. By the relay nobody can connect a Chrome that was not connected before.

What it cannot hold back: a server that somebody has broken into can still have pages opened there in which the person is
signed in, and read them, and hear which tabs are open. The question whether an agent may do that is asked in Ovis, not here.

## What each permission is for

| Permission | Why |
| --- | --- |
| `debugger` | To open a page, show it, read it and press in it. Chrome shows a bar for as long as a page is open. |
| `tabGroups` | Ovis's tabs stand in a group with its name. |
| `activeTab` | To read, as the person presses the button, the address of that one page: Ovis offers itself there. |
| `storage` | Which Ovis this Chrome is connected to, and under which name. |
| `alarms` | To connect again after the PC was off or Chrome was asleep. |
| `offscreen` | An empty document that nobody sees. Without one Chrome gives an extension the least of the processor, and on a busy computer it answers seconds late. |

It asks for no access to websites, and it counts and reports nothing. The key by which an Ovis knows this Chrome is made here
and cannot be read, not even by the extension.

## Privacy and removal

The extension stores paired addresses, names and keys in this Chrome profile. It keeps track of
the tabs it opened for the session. It transmits page pictures, readable text, accessibility
labels and actions to the paired Ovis while those tabs are in use. Sites can show private
information on a page. Use a separate profile if you want to limit which accounts can be
reached. Disconnect from the extension popup or from Ovis settings to revoke the connection.
Remove the extension in Chrome to clear its local data.

## Preparing a store update

Run `bun run package:extension` with the system `zip` utility to produce `dist-extension.zip`.
Inspect the archive and test it with a fresh profile. The minimum version was checked with
Chrome for Testing 145 on Linux, including address-space checks, debugger attachment, tab
groups and accessibility snapshots.

For an existing Chrome Web Store listing, increase the manifest version and provide the
publisher ID, item ID and a short-lived Web Store API access token as `CWS_PUBLISHER_ID`,
`CWS_ITEM_ID` and `CWS_ACCESS_TOKEN` in the release environment. Only
`bun run package:extension --stage` uploads and submits a package for review. If the store is
still processing the upload, check the developer dashboard. The publisher releases the
approved version there. The first listing, screenshots, permission justifications and
privacy disclosures must be completed in the dashboard.

## How it is made

| File | What it is |
| --- | --- |
| [worker.ts](worker.ts) | The life of the extension: every Ovis that it is connected to |
| [ovis.ts](ovis.ts) | One of them, and the ways there, which go on after a cut: by itself, or over the relay |
| [visit.ts](visit.ts), [tabs.ts](tabs.ts) | What agents have open, and Chrome's tabs as the gate has them |
| [stalls.ts](stalls.ts) | Whether the worker has stood still, so that nothing is done late that nobody wants any more |
| [window.ts](window.ts) | The window behind the button |
| [packages/browser/bridge.ts](../../packages/browser/bridge.ts) | All that Ovis and the extension say to each other, by version |

The words are in `_locales`, in English, Korean, Japanese and Simplified Chinese.

# Ovis's extension for Chrome

It connects a person's own Chrome to their own Ovis. Agents that run on the PC with that Ovis can then open web pages in a
window of their own in that Chrome, signed in as the person is there, once the person has said yes to it in Ovis.

It is not in Chrome's store yet, and an Ovis takes one only where it is started with `OVIS_OWN_CHROME_EXTENSION=1`.

## Try it

1. `bun run build:extension` builds it into `dist-extension/`.
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**, press **Load unpacked** and choose that folder.
3. Start Ovis with `OVIS_OWN_CHROME_EXTENSION=1`, and open it in the same Chrome at its address in your own network
   (`localhost`, a private address, or its name in Tailscale).
4. Go to **Settings → Browser → My browsers → Connect → Connect this Chrome**, and press the extension's button while that page
   is open. Where both show the same code, press **Connect** there.

One that was loaded so does not update itself: build it again, and press the round arrow at it on `chrome://extensions`.

## What it holds back by itself

The gate between an agent and the browser is in the extension, not in the server
([packages/browser/gate.ts](../../packages/browser/gate.ts)). It holds also where somebody has broken into that server:

- An agent reaches only the tabs that Ovis opened, and the windows that these open. All other tabs are not listed, read or
  touched.
- Cookies, other storage, files of that computer and the DevTools Protocol as a whole are not handed out. The server names
  what it wants of a short list, and a script by its name: the extension runs its own text of each, and takes no code from
  anybody.
- Pages of private networks and of Ovis itself are refused, whatever a name leads to. A device at home may have an address of the
  internet, too (IPv6), and Chrome does not tell an extension which: so a page from such an address is let through only with https.
- It is connected only to an Ovis that answers from the person's own network ([near.ts](near.ts)). From then on it goes by the
  key of that Ovis: whoever else answers at its address is told nothing.
- Away from that network it comes back over Ovis's relay, where the PC has one on. What goes through is encrypted from the
  extension to the PC, and the relay has no key for it. By the relay nobody can connect a Chrome that was not connected before.

What it cannot hold back: a server that somebody has broken into can still have pages opened there in which the person is
signed in, and read them. The question whether an agent may do that is asked in Ovis, not here.

Behind a proxy that has a private address, every site counts as one of a private network, and is refused.

## What each permission is for

| Permission | Why |
| --- | --- |
| `debugger` | To open a page, show it, read it and press in it. Chrome shows a bar for as long as a page is open. |
| `tabGroups` | Ovis's tabs stand in a group with its name. |
| `activeTab` | To read, as the person presses the button, the address of that one page: Ovis offers itself there. |
| `storage` | Which Ovis this Chrome is connected to, and under which name. |
| `alarms` | To connect again after the PC was off or Chrome was asleep. |

It asks for no access to websites, and it counts and reports nothing. The key by which an Ovis knows this Chrome is made here
and cannot be read, not even by the extension.

## How it is made

| File | What it is |
| --- | --- |
| [worker.ts](worker.ts) | The life of the extension: every Ovis that it is connected to |
| [ovis.ts](ovis.ts) | One of them, and the ways there, which go on after a cut: by itself, or over the relay |
| [visit.ts](visit.ts), [tabs.ts](tabs.ts) | What agents have open, and Chrome's tabs as the gate has them |
| [window.ts](window.ts) | The window behind the button |
| [packages/browser/bridge.ts](../../packages/browser/bridge.ts) | All that Ovis and the extension say to each other, by version |

The words are in `_locales`, in English, Korean, Japanese and Simplified Chinese.

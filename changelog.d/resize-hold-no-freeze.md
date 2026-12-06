### Fixed
- A terminal open on two devices (a phone and a PC) no longer freezes for about a second after you
  switch to one of them while an agent is printing: typed keys showed up late (over half a second)
  and scrolling stood still. The redraw hold after a resize now ends as soon as you type or scroll,
  and output that keeps streaming is held at most once, for 200 ms.

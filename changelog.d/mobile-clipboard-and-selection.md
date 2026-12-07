### Added
- Native iOS (`UIPasteboard`) and Android (`ClipboardManager`) clipboard bridge (`OvisClipboard`)
  so copying, pasting text or images, and OSC 52 writes work reliably across origins without
  WebView gesture-timeout limits.
- Browser-style draggable start/end selection handles with edge auto-scroll for mobile terminal
  touch selections, plus a frozen **Select text** overlay that enables native phone browser text
  selection (OS handles, loupe, and Copy/Share callout menu).

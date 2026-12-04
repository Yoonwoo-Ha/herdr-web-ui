### Changed
- A herdr-core terminal's output reaches the browser in a few large frames instead of thousands of
  small ones: output that follows within 8 ms goes out together, while typing echo still goes out
  at once. `seq 1 200000` shows its last line in about 0.2 s instead of 1.2 s on a desktop, and in
  about 0.8 s instead of 5 s or more on a slow phone through the relay, where such bursts no longer
  end the terminal with a Reconnect button.

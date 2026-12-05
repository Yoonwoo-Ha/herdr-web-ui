### Fixed
- A tap or click in a terminal program that reads the mouse now lands on the cell under the finger on
  phones and high-resolution screens: programs that ask for pixel positions (Textual apps) were
  sent page pixels against a cell size told in screen pixels, so taps hit the top-left rows.
- A click in a program that turns on the mouse without SGR reporting (mode 1000 alone) now reaches
  it on herdr-core within its first 94 columns and rows, the cells those reports can name as text;
  it was dropped before leaving the browser.

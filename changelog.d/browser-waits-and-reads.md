### Added
- Agents wait for a web page by themselves. A press waits until its button is there, can be seen, is free and is not
  disabled, and then until the page that it leads to has come. After a form was sent, an agent no longer reads the page
  before it and sends the form twice.
- `browser.wait` waits for words, an element or an address, or until one is gone. `browser.collect` gathers a long list,
  such as posts or search results, with one call and scrolls by itself.
- Agents read and use what stands in frames, as a form for a card or a list of jobs of another site, and in shadow
  roots. They are told what stands in each field by now, but for passwords, codes and cards.
- An agent is told when a page asks whether somebody is a person, as with reCAPTCHA, and hands it over to you.
- `browser.press` takes other keys that are held, as `Shift+Tab` or `ControlOrMeta+a`.
### Changed
- `browser.read` tells each control in one line instead of twice, which is most of what an agent reads of a page.
  With `visible` it tells what is in view alone. Add `elements` for each control as an object with its selector.
- A web page that never finishes loading is of use after ten seconds, and no longer fails after thirty.
### Fixed
- `browser.type` goes on after what the named field has, and no longer in the middle of it.
- An agent is told why a press failed, such as that something lies over the button, and why a page did not load.

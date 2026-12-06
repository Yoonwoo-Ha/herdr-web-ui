### Fixed
- Compact GitHub and GitLab link chips now copy their full URL when selected whole (with or without
  math, in chat and Markdown previews), and turn changed-files summary buttons are preserved on
  clipboard copies that include rendered math.
- The turn changed-files summary header now keeps the 44px touch target on coarse pointers, and
  `turnChangedFiles` avoids running `lineDiff` on live turns or turns without an answer.
- Opening the background tasks panel from the "Waiting for background tasks" footer now moves focus
  into the panel and restores it on Escape, and the footer stays non-interactive when the composer
  is unmounted (such as while observing a pane).
- Chat minimap ticks now expose their turn preview text as an accessible description
  (`aria-description`), and prompt option labels mixing inline code and text no longer gain an
  unintended flex gap between fragments.
- `apply_patch` moves (`*** Move to:`) now list the destination path in the turn file summary,
  patch body lines starting with `+++` or `---` are counted in diff stats, code fence titles
  (`ts title="x.ts"`) now reach code block headers, and "Copy table as Markdown" escapes
  backslashes and Markdown-active characters.

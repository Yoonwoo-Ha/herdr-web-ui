### Removed
- The superseded `ovis-join:1:` PC invite CLI (`ovis join`), installer flags (`--join`,
  `--join-file`, `OVIS_JOIN`), and test vectors; add PCs with `ovis login` (`ovis add`).
- Pre-rename `herdr-web-ui` browser storage, cookie, and state-directory migration shims.
- A browser signed in or paired before the herdr-web-ui rename (old cookie) is signed out, and
  signs in or pairs again.

### Maintenance
- Removed unused dev, media-capture, trial-join, agent-matrix, and one-off QA/benchmark scripts,
  the weekly OMP 19.4 legacy-scraping workflow, orphaned app icon/splash PNGs, and dead legacy
  test fixtures.

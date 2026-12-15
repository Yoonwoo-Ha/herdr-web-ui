### Fixed
- Mobile terminal key bar now stays cleanly separated from the terminal viewport when the soft keyboard opens: `.pane-terminal` isolates and clips its positioned layers, `.key-bar` paints above the terminal stacking context, and the floating key bar keeps a small top gap clear of the cursor row.

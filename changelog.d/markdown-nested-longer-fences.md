### Fixed
- Streaming Markdown no longer mutates characters inside a code block indented under a nested list
  item while it arrives, and a closing backtick fence at least as long as its opener closes both
  top-level and nested-item code blocks.

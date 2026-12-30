### Fixed
- An answer of Codex that quotes `<oai-mem-citation>` in a code block or in a list is shown to its end.
  Everything after that tag was missing from Chat.
- Chat names the model and the effort of a new Codex in Fast mode before its first answer.
- Codex's limits show within 5 seconds, not 15, when OpenAI does not say until when limit resets are good.
- A file that Codex cites in an answer is a link that opens it, no longer `:codex-file-citation{…}`.

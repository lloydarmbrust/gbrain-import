# TODOs

Open items deferred from v0.1.0. Items are ordered roughly by priority.

---

## Open

### Real-data validation before npm publish

The npm publish workflow exists (`.github/workflows/publish.yml`) but is dormant.
Before activating: run the full pipeline against a real Gmail `.mbox` and a real
ChatGPT export, verify the quality gate produces sensible pages, check the
Obsidian adapter output for formatting issues.

### GBrain adapter integration test

The GBrain adapter (`src/adapters/gbrain/index.ts`) is tested with a mock client.
Add a real integration test against a running GBrain instance (`gbrain >= 0.19.0`)
to verify `putPage` and `addLinksBatch` behave as expected end-to-end.

### ChatGPT agent-driven mode example in README

The README's ChatGPT quick-start only shows `--api` mode. Add an agent-driven
example parallel to the Gmail section so it's clear both modes work for both
connectors.

### Tune default batch size for large archives

The current batch size (threads-per-batch) was chosen conservatively. Profile
against a large archive (10k+ threads) to find the optimal balance between
token cost and extraction quality.

### `--input` flag for MCP server

The MCP server currently requires `--workspace` (an existing, pre-indexed workspace).
Add `--input` support so the MCP server can index on first run, making it a
one-command setup path.

### LinkedIn / Twitter connectors

The `Connector` interface is designed to be extended. LinkedIn and Twitter/X are
the next highest-value sources after Gmail and ChatGPT.

### Progress output in `--api` mode

`runApiLoop` logs progress to stderr but doesn't show a completion percentage or
ETA. Add batch N/total tracking.

---

## Completed

- v0.1.0 (2026-05-11) — Gmail connector (mbox + Google Takeout), ChatGPT connector
  (single file + directory), GBrain adapter, Obsidian adapter, agent-driven mode,
  `--api` mode, MCP `store_batch_results` tool, 50 tests.

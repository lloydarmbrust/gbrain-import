# Changelog

All notable changes to gbrain-import are documented here.

---

## [0.1.0] — 2026-05-11

**Initial release. Two connectors, two adapters, agent-driven and API modes.**

`gbrain-import` turns Gmail `.mbox` exports and ChatGPT conversation archives into structured knowledge pages. It extracts people, companies, projects, and ideas — with timeline events, confidence scores, and source provenance — and writes them as clean markdown ready for semantic search in GBrain or Obsidian.

The extraction pipeline runs in two modes. Agent-driven mode (default) prints batch prompts as JSON to stdout so your agent (Claude Code, any MCP-capable client) processes them via the `store_batch_results` tool — resumable, no API keys required at index time. `--api` mode calls Anthropic directly with a configurable concurrency pool, default 5 parallel calls using `claude-haiku-4-5-20251001`.

Quality gate: only entities appearing in 3+ threads with 2+ extracted events become pages. Everything else is kept in SQLite for future use. The gate is intentionally conservative — it keeps noise out of the brain.

### What's in v0.1.0

**Connectors**
- Gmail connector: parses `.mbox` files and Google Takeout `Mail/` directories. Indexes threads into SQLite (no API calls), then extracts entities in batches. Resolve pass deduplicates by email address and domain before materializing.
- ChatGPT connector: handles single `conversations.json` or a directory of `conversations-*.json` files. Deduplicates by normalized `type::name` key, keeps highest-confidence extraction across batches.

**Adapters**
- GBrain adapter: writes pages to a running GBrain instance via its engine API. Two-pass write (pages first, then link edges). Merges body on collision so re-runs are safe. Requires `gbrain >= 0.19.0` as an optional peer dep.
- Obsidian adapter: writes `.md` files directly to a vault at `<vault>/<connector>/<slug>.md`. YAML frontmatter, `# Title` header, `<!-- timeline -->` sentinel for timeline sections, `[[wikilinks]]` in a `## Links` footer. No GBrain required.

**Extraction pipeline**
- Three stages: index (fast, no API), extract (LLM reads batches), materialize (resolve + quality gate + write).
- Agent-driven mode: prints `{ type, batchId, estimatedTokens, threadCount, prompt }` JSON lines to stdout. Resumable — re-run any batch without double-counting (`storeBatchResults` is idempotent via DELETE-before-INSERT).
- `--api` mode: `ConcurrencyPool` processes all pending batches in parallel. Default model `claude-haiku-4-5-20251001`, default concurrency 5.
- Stranded `in_progress` batches (older than 30 minutes) are reset to `failed` on startup.

**MCP server**
- Minimal JSON-RPC 2.0 stdio server exposing one tool: `store_batch_results`.
- Accepts `{ batchId, result }`, routes to the correct connector's storage function.
- Start with `--mcp --workspace <path> --connector <gmail|chatgpt>`.

**Tests**
- 50 tests across 10 files. Unit tests only — no API keys, no network, no filesystem side effects outside temp dirs.
- Covers: CLI flags, connector detect/materialize, adapter write/dry-run/sourcePrefix, storeBatchResults idempotency, source-prefix collision isolation, and the `<!-- timeline -->` markdown contract.

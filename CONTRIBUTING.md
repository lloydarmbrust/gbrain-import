# Contributing

## Requirements

- **Bun >= 1.1.0** — required. The codebase uses `bun:sqlite` and Bun's test runner.
  Node and Deno are not supported.
- No other runtime dependencies to install manually.

## Setup

```bash
git clone https://github.com/lloydarmbrust/gbrain-import.git
cd gbrain-import
bun install
```

## Running tests

```bash
bun test
```

50 tests across 10 files. All tests are unit tests — no API keys, no network, no
external services. Tests use in-memory SQLite (`:memory:`) and temp directories.

Tests must pass before any PR is merged.

## Project structure

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full pipeline design. Short version:

- `src/core/types.ts` — `Connector` and `OutputAdapter` interfaces. Start here.
- `src/connectors/` — one directory per connector (`gmail`, `chatgpt`)
- `src/adapters/` — one directory per output adapter (`gbrain`, `obsidian`)
- `src/cli.ts` — CLI entry point
- `src/mcp.ts` — MCP stdio server

## Adding a connector

1. Create `src/connectors/<name>/index.ts` implementing the `Connector` interface
   from `src/core/types.ts`.
2. Implement five methods: `detect`, `index`, `extract`, `resolve`, `materialize`.
   - `extract` is an async generator yielding `ExtractBatch` objects.
   - `materialize` must be pure — no filesystem writes, no API calls.
3. Register the connector in `src/cli.ts` alongside `gmail` and `chatgpt`.
4. Add tests in `test/connectors/<name>.detect.test.ts` and
   `test/connectors/<name>.materialize.test.ts`.

`storeBatchResults` must be idempotent: delete existing results for the batch before
inserting new ones. See `src/connectors/gmail/extract.ts` for the pattern.

## Adding an adapter

1. Create `src/adapters/<name>/index.ts` implementing the `OutputAdapter` interface:
   ```ts
   interface OutputAdapter {
     write(pages: StructuredPage[]): Promise<void>;
   }
   ```
2. Honor the `dryRun` option — when true, log what would be written but don't write.
3. Honor the `sourcePrefix` option — prepend it to every slug before writing.
4. Register the adapter in the `writePages` function in `src/cli.ts`.
5. Add tests in `test/adapters/<name>.test.ts`.

## Markdown contract

All pages use `<!-- timeline -->` as the sentinel separating the main body from the
timeline section. Never use bare `---` as a section separator — it renders as a
horizontal rule in markdown. This is tested in `test/markdown-contract.test.ts` and
all new connectors must pass it.

## Code conventions

- No comments explaining *what* code does — only comments for non-obvious *why*.
- No error handling for scenarios that can't happen; trust SQLite constraints and
  TypeScript types at internal boundaries.
- Validate only at system boundaries: CLI flags, external file paths, LLM responses.
- `materialize()` is a pure function. Keep it that way.
- Tests use `bun:test` (`describe`, `it`, `expect`). No Jest-specific APIs.

## Releasing

Releases are tag-triggered. When ready:

```bash
# Bump VERSION
echo "0.2.0" > VERSION

# Update CHANGELOG.md with the new entry

# Commit and tag
git add VERSION CHANGELOG.md
git commit -m "chore: release 0.2.0"
git tag v0.2.0
git push && git push --tags
```

The GitHub Actions workflow (`.github/workflows/publish.yml`) runs `bun test` then
`bun publish --access public` automatically on any `v*` tag.

Publishing is currently gated on real-data testing. See TODOS.md.

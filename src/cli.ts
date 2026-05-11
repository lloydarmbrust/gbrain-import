#!/usr/bin/env bun
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'fs';
import { join, resolve } from 'path';
import { createHash } from 'crypto';
import type { ImportOptions, Connector } from './core/types.ts';
import { log, noColor } from './core/utils.ts';

const VERSION = '0.1.0';

const HELP = `
gbrain-import v${VERSION}

Usage:
  gbrain-import --input <path> [options]

Options:
  --input <path>         Path to the email archive (.mbox, Mail/ dir) or ChatGPT export dir
  --connector <name>     Connector: gmail | chatgpt (auto-detected if omitted)
  --adapter <name>       Output adapter: gbrain | obsidian (default: gbrain)
  --vault <path>         Obsidian vault path (required for --adapter obsidian)
  --account <name>       Account label for metadata
  --workspace <dir>      SQLite workspace directory (default: ~/.gbrain-import/<hash>)
  --api                  Use Anthropic API directly instead of agent-driven mode
  --model <model>        Model ID for --api mode (default: claude-haiku-4-5-20251001)
  --concurrency <n>      Concurrent API calls for --api mode (default: 5)
  --dry-run              Show what would be written without writing
  --quiet                Suppress progress output
  --json                 Output JSON summary
  --mcp                  Start MCP stdio server
  --version              Print version
  --help                 Show this help

Examples:
  # Index Gmail .mbox and print extraction batches for agent to process
  gbrain-import --input ~/Downloads/Mail.mbox

  # Index ChatGPT export and run API extraction directly
  gbrain-import --input ~/Downloads/chatgpt-export --api

  # Write to Obsidian vault
  gbrain-import --input ~/Downloads/Mail.mbox --adapter obsidian --vault ~/Documents/Brain

  # Start MCP server pointing at an existing workspace
  gbrain-import --mcp --workspace ~/.gbrain-import/my-workspace
`.trim();

// ── Workspace ──

function resolveWorkspace(input: string, connectorName: string, optWorkspace?: string): string {
  if (optWorkspace) return resolve(optWorkspace);
  const hash = createHash('sha256')
    .update(`${connectorName}:${resolve(input)}`)
    .digest('hex')
    .slice(0, 12);
  const dir = join(process.env.HOME || '~', '.gbrain-import', hash);
  return dir;
}

function openDb(workspace: string, connectorName: string): Database {
  mkdirSync(workspace, { recursive: true });
  const dbFile = connectorName === 'chatgpt' ? 'chatgpt.db' : 'gmail.db';
  return new Database(join(workspace, dbFile), { create: true });
}

// ── Connector auto-detection ──

async function loadConnector(name: string): Promise<Connector> {
  if (name === 'chatgpt') {
    const { ChatGPTConnector } = await import('./connectors/chatgpt/index.ts');
    return new ChatGPTConnector();
  }
  const { GmailConnector } = await import('./connectors/gmail/index.ts');
  return new GmailConnector();
}

function detectConnector(input: string): string {
  // Try to detect without importing — just check path patterns
  const lower = input.toLowerCase();
  if (lower.includes('chatgpt') || lower.includes('conversations')) return 'chatgpt';
  if (lower.endsWith('.mbox') || lower.endsWith('.mbox/')) return 'gmail';
  // Check if it's a directory with conversations.json
  if (existsSync(join(input, 'conversations.json'))) return 'chatgpt';
  if (existsSync(input + '/conversations.json')) return 'chatgpt';
  // Default to gmail
  return 'gmail';
}

// ── Main ──

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.includes('--version')) {
    console.log(VERSION);
    process.exit(0);
  }

  if (args.includes('--help') || args.length === 0) {
    console.log(HELP);
    process.exit(0);
  }

  // MCP mode: delegate to mcp.ts
  if (args.includes('--mcp')) {
    await import('./mcp.ts');
    return;
  }

  const opts: ImportOptions = { input: '' };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--input': opts.input = args[++i]; break;
      case '--connector': opts.connector = args[++i]; break;
      case '--adapter': opts.adapter = args[++i] as any; break;
      case '--vault': opts.vault = args[++i]; break;
      case '--account': opts.account = args[++i]; break;
      case '--workspace': opts.workspace = args[++i]; break;
      case '--api': opts.api = true; break;
      case '--model': opts.model = args[++i]; break;
      case '--concurrency': opts.concurrency = parseInt(args[++i], 10); break;
      case '--dry-run': opts.dryRun = true; break;
      case '--quiet': opts.quiet = true; break;
      case '--json': opts.json = true; break;
    }
  }

  if (!opts.input) {
    console.error('Error: --input is required');
    process.exit(1);
  }

  if (!existsSync(opts.input)) {
    console.error(`Error: input path not found: ${opts.input}`);
    process.exit(1);
  }

  if (opts.adapter === 'obsidian' && !opts.vault) {
    console.error('Error: --vault is required when using --adapter obsidian');
    process.exit(1);
  }

  // Detect connector
  const connectorName = opts.connector || detectConnector(opts.input);
  const connector = await loadConnector(connectorName);

  // Verify connector can handle this input
  if (!connector.detect(opts.input)) {
    console.error(`Error: connector '${connectorName}' cannot detect input at: ${opts.input}`);
    process.exit(1);
  }

  const workspace = resolveWorkspace(opts.input, connectorName, opts.workspace);
  const db = openDb(workspace, connectorName);

  log(`[gbrain-import] connector=${connectorName} workspace=${workspace}`, opts.quiet);

  // Stage 1: Index
  log('[gbrain-import] indexing...', opts.quiet);
  await connector.index(opts.input, db, { account: opts.account, quiet: opts.quiet });

  if (opts.api) {
    // API mode: run extraction directly via Anthropic SDK
    log('[gbrain-import] running API extraction...', opts.quiet);
    const { runApiLoop } = await import('./core/api-loop.ts');

    // Determine which storeBatchResults to use
    const storeFn = connectorName === 'chatgpt'
      ? (await import('./connectors/chatgpt/extract.ts')).storeBatchResults
      : (await import('./connectors/gmail/extract.ts')).storeBatchResults;

    const { processed, failed } = await runApiLoop(db, connector, {
      model: opts.model,
      concurrency: opts.concurrency,
      quiet: opts.quiet,
      storeResults: (batchId, result) => storeFn(db, parseInt(batchId, 10), result as any),
    });

    log(`[gbrain-import] extraction complete: ${processed} processed, ${failed} failed`, opts.quiet);

    // Stage 3: Resolve
    log('[gbrain-import] resolving...', opts.quiet);
    await connector.resolve(db);

    // Stage 4: Materialize + Write
    log('[gbrain-import] materializing...', opts.quiet);
    const pages = connector.materialize(db);
    log(`[gbrain-import] ${pages.length} pages to write`, opts.quiet);

    await writePages(pages, opts, connectorName);
  } else {
    // Agent-driven mode: print batch prompts to stdout for the agent
    log('[gbrain-import] agent-driven mode — printing batches', opts.quiet);

    let batchCount = 0;
    for await (const batch of connector.extract(db)) {
      console.log(JSON.stringify({
        type: 'batch',
        batchId: batch.batchId,
        estimatedTokens: batch.estimatedTokens,
        threadCount: batch.threadIds.length,
        prompt: batch.prompt,
      }));
      batchCount++;
    }

    log(`[gbrain-import] printed ${batchCount} batches — use MCP store_batch_results to store results`, opts.quiet);
    log(`[gbrain-import] workspace: ${workspace}`, opts.quiet);
  }

  db.close();
}

async function writePages(
  pages: any[],
  opts: ImportOptions,
  connectorName: string,
): Promise<void> {
  if (opts.adapter === 'obsidian') {
    const { ObsidianAdapter } = await import('./adapters/obsidian/index.ts');
    const adapter = new ObsidianAdapter({
      vaultPath: opts.vault!,
      sourcePrefix: connectorName,
      dryRun: opts.dryRun,
      quiet: opts.quiet,
    });
    await adapter.write(pages);
  } else {
    // GBrain adapter — requires gbrain to be available
    let gbrain: any;
    try {
      gbrain = await import('gbrain');
    } catch {
      console.error('Error: gbrain package not found. Install it or use --adapter obsidian');
      process.exit(1);
    }

    const { GBrainAdapter } = await import('./adapters/gbrain/index.ts');
    const engine = await gbrain.createEngine();
    const adapter = new GBrainAdapter({
      client: engine,
      sourcePrefix: connectorName,
      dryRun: opts.dryRun,
      quiet: opts.quiet,
    });
    await adapter.write(pages);
  }
}

main().catch(err => {
  process.stderr.write(`Fatal: ${err.message}\n`);
  process.exit(1);
});

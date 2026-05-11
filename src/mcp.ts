#!/usr/bin/env bun
/**
 * MCP stdio server for gbrain-import.
 *
 * Exposes one tool: store_batch_results
 *
 * Usage:
 *   bunx gbrain-import --mcp
 *   or: bun run src/mcp.ts --workspace <dir> --connector <gmail|chatgpt>
 */

import { Database } from 'bun:sqlite';
import { join, resolve } from 'path';
import { existsSync } from 'fs';
import { storeBatchResults as storeGmailResults } from './connectors/gmail/extract.ts';
import { storeBatchResults as storeChatGPTResults } from './connectors/chatgpt/extract.ts';

// ── Minimal MCP protocol ──

interface McpRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: any;
}

interface McpResponse {
  jsonrpc: '2.0';
  id: string | number;
  result?: any;
  error?: { code: number; message: string };
}

function send(response: McpResponse): void {
  process.stdout.write(JSON.stringify(response) + '\n');
}

function sendError(id: string | number, code: number, message: string): void {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

// ── Tool definitions ──

const TOOLS = [
  {
    name: 'store_batch_results',
    description: 'Store extraction results for a completed batch.',
    inputSchema: {
      type: 'object',
      properties: {
        batchId: {
          type: 'string',
          description: 'The batch ID to store results for.',
        },
        result: {
          type: 'object',
          description: 'Extraction result JSON (people, companies, projects, etc.)',
        },
      },
      required: ['batchId', 'result'],
    },
  },
];

// ── Server State ──

let db: Database | null = null;
let connectorName: string = 'gmail';

function initDb(workspace: string, connector: string): void {
  connectorName = connector;
  const dbFile = connector === 'chatgpt' ? 'chatgpt.db' : 'gmail.db';
  const dbPath = join(resolve(workspace), dbFile);
  if (!existsSync(dbPath)) {
    throw new Error(`Database not found: ${dbPath}`);
  }
  db = new Database(dbPath);
}

// ── Handler ──

function handleStoreBatchResults(batchId: string, result: unknown): string {
  if (!db) throw new Error('Database not initialized');

  const id = parseInt(batchId, 10);
  if (isNaN(id)) throw new Error(`Invalid batchId: ${batchId}`);

  if (connectorName === 'chatgpt') {
    storeChatGPTResults(db, id, result as any);
  } else {
    storeGmailResults(db, id, result as any);
  }

  return `Batch ${batchId} stored successfully`;
}

// ── Main Loop ──

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let workspace = './workspace';

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--workspace') workspace = args[++i];
    if (args[i] === '--connector') connectorName = args[++i];
  }

  try {
    initDb(workspace, connectorName);
  } catch (err: any) {
    process.stderr.write(`[mcp] Warning: ${err.message}\n`);
  }

  const rl = await import('readline');
  const iface = rl.createInterface({ input: process.stdin });

  iface.on('line', (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let req: McpRequest;
    try {
      req = JSON.parse(trimmed);
    } catch {
      return;
    }

    const { id, method, params } = req;

    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'gbrain-import', version: '0.1.0' },
        },
      });
      return;
    }

    if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};

      if (toolName === 'store_batch_results') {
        try {
          const msg = handleStoreBatchResults(toolArgs.batchId, toolArgs.result);
          send({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: msg }] },
          });
        } catch (err: any) {
          sendError(id, -32603, err.message);
        }
        return;
      }

      sendError(id, -32601, `Unknown tool: ${toolName}`);
      return;
    }

    if (method === 'notifications/initialized') {
      return; // no response needed
    }

    sendError(id, -32601, `Unknown method: ${method}`);
  });

  iface.on('close', () => {
    db?.close();
    process.exit(0);
  });
}

main().catch(err => {
  process.stderr.write(`[mcp] Fatal: ${err.message}\n`);
  process.exit(1);
});

import { Database } from 'bun:sqlite';
import { existsSync, readdirSync } from 'fs';
import { join, basename } from 'path';
import type { Connector, ExtractBatch, IndexOptions, StructuredPage } from '../../core/types.ts';
import { indexChatGPT } from './index-chatgpt.ts';
import { buildExtractionPrompt, getPendingBatches, storeBatchResults } from './extract.ts';
import { materializeFromDb } from './materialize.ts';

export class ChatGPTConnector implements Connector {
  readonly name = 'chatgpt';

  detect(path: string): boolean {
    if (!path) return false;
    const lower = path.toLowerCase();
    // Single conversations.json file
    if (basename(lower) === 'conversations.json' && existsSync(path)) return true;
    // Directory with conversations-*.json files
    if (existsSync(path)) {
      try {
        const files = readdirSync(path);
        if (files.some(f => f.startsWith('conversations') && f.endsWith('.json'))) return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  async index(path: string, db: Database, opts: IndexOptions = {}): Promise<void> {
    await indexChatGPT(path, db, opts);
  }

  async *extract(db: Database): AsyncGenerator<ExtractBatch> {
    // Reset stranded in_progress batches
    const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    db.exec(`
      UPDATE batches SET status = 'failed', error = 'stranded: reset on startup'
       WHERE status = 'in_progress' AND created_at < '${cutoff}'
    `);

    const batches = getPendingBatches(db);
    for (const batch of batches) {
      db.query("UPDATE batches SET status = 'in_progress' WHERE batch_id = ?").run(batch.batch_id);

      const convIds: string[] = JSON.parse(batch.conversation_ids as unknown as string);
      const { prompt, estimatedTokens } = buildExtractionPrompt(db, convIds);

      yield {
        batchId: String(batch.batch_id),
        prompt,
        threadIds: convIds,
        estimatedTokens,
      };
    }
  }

  async resolve(_db: Database): Promise<void> {
    // ChatGPT entities don't have emails to merge — no-op
  }

  materialize(db: Database): StructuredPage[] {
    return materializeFromDb(db);
  }
}

export default new ChatGPTConnector();

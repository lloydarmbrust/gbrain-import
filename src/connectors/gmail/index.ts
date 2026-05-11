import { Database } from 'bun:sqlite';
import { existsSync } from 'fs';
import { basename } from 'path';
import type { Connector, ExtractBatch, IndexOptions, StructuredPage } from '../../core/types.ts';
import { indexMbox } from './index-mbox.ts';
import { getPendingBatches, buildExtractionPrompt, buildThreadSummary, storeBatchResults, markBatchFailed, ensureSchema, estimateActualTokens } from './extract.ts';
import { resolveDeepEntities } from './resolve.ts';
import { materializeFromDb } from './materialize.ts';

export class GmailConnector implements Connector {
  readonly name = 'gmail';

  detect(path: string): boolean {
    if (!path) return false;
    const lower = path.toLowerCase();
    // .mbox file
    if (lower.endsWith('.mbox') && existsSync(path)) return true;
    // Mail/ directory from Google Takeout
    const base = basename(path.replace(/\/$/, ''));
    if (base === 'Mail' && existsSync(path)) return true;
    return false;
  }

  async index(path: string, db: Database, opts: IndexOptions = {}): Promise<void> {
    await indexMbox(path, db, opts);
  }

  async *extract(db: Database): AsyncGenerator<ExtractBatch> {
    ensureSchema(db);
    // Reset stranded in_progress batches (older than 30 min)
    const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    db.exec(`
      UPDATE batches SET status = 'failed', error = 'stranded: reset on startup'
       WHERE status = 'in_progress' AND created_at < '${cutoff}'
    `);

    const batches = getPendingBatches(db);
    for (const batch of batches) {
      db.query("UPDATE batches SET status = 'in_progress' WHERE batch_id = ?").run(batch.batch_id);

      const threadIds: string[] = JSON.parse(batch.thread_ids as unknown as string);
      const summaries = threadIds.map(tid => buildThreadSummary(db, tid, false));
      const prompt = buildExtractionPrompt(summaries, false);

      yield {
        batchId: String(batch.batch_id),
        prompt,
        threadIds,
        estimatedTokens: estimateActualTokens(prompt),
      };
    }
  }

  async resolve(db: Database): Promise<void> {
    ensureSchema(db);
    resolveDeepEntities(db);
  }

  materialize(db: Database): StructuredPage[] {
    ensureSchema(db);
    return materializeFromDb(db);
  }
}

export default new GmailConnector();

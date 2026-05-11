import Anthropic from '@anthropic-ai/sdk';
import type { Database } from 'bun:sqlite';
import type { Connector, ExtractBatch } from './types.ts';

const DEFAULT_CONCURRENCY = 5;
const DEFAULT_MODEL = 'claude-haiku-4-5-20251001';

interface ApiLoopOptions {
  model?: string;
  concurrency?: number;
  quiet?: boolean;
  storeResults: (batchId: string, result: unknown) => void;
}

class ConcurrencyPool {
  private running = 0;
  private queue: (() => Promise<void>)[] = [];
  private limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const execute = async () => {
        this.running++;
        try {
          const result = await fn();
          resolve(result);
        } catch (err) {
          reject(err);
        } finally {
          this.running--;
          if (this.queue.length > 0) {
            const next = this.queue.shift()!;
            next();
          }
        }
      };

      if (this.running < this.limit) {
        execute();
      } else {
        this.queue.push(execute);
      }
    });
  }

  async drain(): Promise<void> {
    while (this.running > 0 || this.queue.length > 0) {
      await new Promise(r => setTimeout(r, 50));
    }
  }
}

async function callClaude(
  client: Anthropic,
  model: string,
  prompt: string,
): Promise<unknown> {
  const message = await client.messages.create({
    model,
    max_tokens: 8192,
    messages: [{ role: 'user', content: prompt }],
  });

  const textBlock = message.content.find(b => b.type === 'text');
  if (!textBlock || textBlock.type !== 'text') {
    throw new Error('No text block in Claude response');
  }

  const text = textBlock.text.trim();

  // Strip markdown code fences if present
  const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const jsonText = jsonMatch ? jsonMatch[1].trim() : text;

  return JSON.parse(jsonText);
}

export async function runApiLoop(
  db: Database,
  connector: Connector,
  options: ApiLoopOptions,
): Promise<{ processed: number; failed: number }> {
  const client = new Anthropic();
  const model = options.model || DEFAULT_MODEL;
  const pool = new ConcurrencyPool(options.concurrency || DEFAULT_CONCURRENCY);

  let processed = 0;
  let failed = 0;

  const batches: ExtractBatch[] = [];
  for await (const batch of connector.extract(db)) {
    batches.push(batch);
  }

  if (!options.quiet) {
    process.stderr.write(`[api-loop] processing ${batches.length} batches with model=${model}\n`);
  }

  await Promise.all(
    batches.map(batch =>
      pool.run(async () => {
        try {
          const result = await callClaude(client, model, batch.prompt);
          options.storeResults(batch.batchId, result);
          processed++;
          if (!options.quiet) {
            process.stderr.write(`[api-loop] batch ${batch.batchId} done\n`);
          }
        } catch (err: any) {
          failed++;
          if (!options.quiet) {
            process.stderr.write(`[api-loop] batch ${batch.batchId} failed: ${err.message}\n`);
          }
        }
      }),
    ),
  );

  await pool.drain();
  return { processed, failed };
}

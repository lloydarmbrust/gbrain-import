import { describe, it, expect, beforeEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { initSchema } from '../src/connectors/chatgpt/index-chatgpt.ts';
import { storeBatchResults } from '../src/connectors/chatgpt/extract.ts';

function seed(db: Database) {
  db.query(`
    INSERT INTO batches (conversation_ids, status, estimated_tokens, created_at)
    VALUES (?, 'pending', 100, ?)
  `).run(JSON.stringify(['conv-1', 'conv-2']), new Date().toISOString());
}

const RESULT_V1 = {
  people: [{ name: 'Alice', entity_type: 'person', description: 'v1', key_facts: '', confidence: 0.9, provenance: { conversation_ids: ['conv-1'], titles: [], date_range: { start: '', end: '' } } }],
  companies: [],
  projects: [],
  ideas: [],
  concepts: [],
  events: [],
};

const RESULT_V2 = {
  people: [{ name: 'Bob', entity_type: 'person', description: 'v2', key_facts: '', confidence: 0.85, provenance: { conversation_ids: ['conv-1'], titles: [], date_range: { start: '', end: '' } } }],
  companies: [],
  projects: [],
  ideas: [],
  concepts: [],
  events: [],
};

describe('storeBatchResults idempotency', () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(':memory:');
    initSchema(db);
    seed(db);
  });

  it('stores results and marks batch completed', () => {
    storeBatchResults(db, 1, RESULT_V1);
    const batch = db.query('SELECT status FROM batches WHERE batch_id = 1').get() as any;
    expect(batch.status).toBe('completed');
    const entities = db.query('SELECT * FROM extracted_entities WHERE batch_id = 1').all();
    expect(entities).toHaveLength(1);
  });

  it('replaces prior results on re-submission (idempotent)', () => {
    storeBatchResults(db, 1, RESULT_V1);
    storeBatchResults(db, 1, RESULT_V2);

    const entities = db.query('SELECT * FROM extracted_entities WHERE batch_id = 1').all() as any[];
    // Should have only 1 entity (Bob, not Alice), not 2
    expect(entities).toHaveLength(1);
    expect(entities[0].name).toBe('Bob');
  });

  it('does not leak rows from prior submission', () => {
    // First pass: store RESULT_V1 with 1 person
    storeBatchResults(db, 1, RESULT_V1);
    // Second pass: store RESULT_V2 with 1 different person
    storeBatchResults(db, 1, RESULT_V2);

    const total = (db.query('SELECT COUNT(*) as cnt FROM extracted_entities').get() as any).cnt;
    expect(total).toBe(1);
  });
});

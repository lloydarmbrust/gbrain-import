import { describe, it, expect, beforeEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { initSchema } from '../../src/connectors/chatgpt/index-chatgpt.ts';
import { materializeFromDb } from '../../src/connectors/chatgpt/materialize.ts';

function seedDb(db: Database) {
  // Insert an entity with provenance
  const provenance = JSON.stringify({
    conversation_ids: ['conv-1', 'conv-2'],
    titles: ['Test convo'],
    date_range: { start: '2024-01-01', end: '2024-06-01' },
  });

  db.query(`
    INSERT INTO extracted_entities (name, entity_type, description, key_facts, confidence, provenance, batch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('Alice Example', 'person', 'A test person.', '', 0.9, provenance, 1);

  db.query(`
    INSERT INTO extracted_entities (name, entity_type, description, key_facts, confidence, provenance, batch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('Acme Corp', 'company', 'A test company.', 'Makes widgets.', 0.85, provenance, 1);

  // Duplicate person — should be merged
  db.query(`
    INSERT INTO extracted_entities (name, entity_type, description, key_facts, confidence, provenance, batch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('alice example', 'person', 'Lower confidence copy.', '', 0.5, provenance, 2);

  // Timeline event for Alice
  const event = JSON.stringify({
    date: '2024-03-15',
    entity_name: 'Alice Example',
    entity_type: 'person',
    description: 'Met at conference.',
  });
  db.query('INSERT INTO extracted_events (data, batch_id) VALUES (?, ?)').run(event, 1);
}

describe('ChatGPT materializeFromDb', () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(':memory:');
    initSchema(db);
    seedDb(db);
  });

  it('returns StructuredPage[] for each unique entity', () => {
    const pages = materializeFromDb(db);
    // Alice appears twice but should be deduplicated to 1
    const alicePages = pages.filter(p => p.title.toLowerCase().includes('alice'));
    expect(alicePages).toHaveLength(1);
    // Acme should produce 1
    const acmePages = pages.filter(p => p.title.toLowerCase().includes('acme'));
    expect(acmePages).toHaveLength(1);
  });

  it('deduplicates by normalized name+type, keeping higher confidence', () => {
    const pages = materializeFromDb(db);
    const alice = pages.find(p => p.title.toLowerCase() === 'alice example');
    expect(alice).toBeDefined();
    expect(alice!.frontmatter.confidence).toBe(0.9);
  });

  it('slug is directory/slugified-name', () => {
    const pages = materializeFromDb(db);
    const alice = pages.find(p => p.title.toLowerCase() === 'alice example');
    expect(alice!.slug).toBe('people/alice-example');
  });

  it('includes chatgpt-source tag', () => {
    const pages = materializeFromDb(db);
    const alice = pages.find(p => p.slug === 'people/alice-example');
    expect(alice!.tags).toContain('chatgpt-source');
  });

  it('includes timeline entry in body when events exist', () => {
    const pages = materializeFromDb(db);
    const alice = pages.find(p => p.slug === 'people/alice-example');
    expect(alice!.body).toContain('<!-- timeline -->');
    expect(alice!.body).toContain('2024-03-15');
  });

  it('returns empty array when no entities', () => {
    const emptyDb = new Database(':memory:');
    initSchema(emptyDb);
    expect(materializeFromDb(emptyDb)).toEqual([]);
  });

  it('skips entities with empty names', () => {
    db.query(`
      INSERT INTO extracted_entities (name, entity_type, description, key_facts, confidence, provenance, batch_id)
      VALUES ('', 'person', '', '', 0.5, '{}', 3)
    `).run();
    const pages = materializeFromDb(db);
    const empty = pages.filter(p => !p.title.trim());
    expect(empty).toHaveLength(0);
  });
});

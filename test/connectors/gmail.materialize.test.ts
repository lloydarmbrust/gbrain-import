import { describe, it, expect, beforeEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { initSchema } from '../../src/connectors/gmail/index-mbox.ts';
import { ensureSchema } from '../../src/connectors/gmail/extract.ts';
import { materializeFromDb } from '../../src/connectors/gmail/materialize.ts';

function seedDb(db: Database) {
  // Insert a resolved entity that passes the 3+/2+ gate
  const now = new Date().toISOString();
  db.query(`
    INSERT INTO entities_resolved
      (type, canonical_name, canonical_slug, aliases, emails, domains,
       source_facts, thread_count, event_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'person',
    'Bob Builder',
    'bob-builder',
    JSON.stringify(['Bob B.', 'Robert Builder']),
    JSON.stringify(['bob@example.com']),
    JSON.stringify([]),
    JSON.stringify([1, 2, 3]),
    5,
    3,
    now,
  );

  // Entity that fails the gate (thread_count < 3)
  db.query(`
    INSERT INTO entities_resolved
      (type, canonical_name, canonical_slug, aliases, emails, domains,
       source_facts, thread_count, event_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'company',
    'Tiny Corp',
    'tiny-corp',
    JSON.stringify([]),
    JSON.stringify([]),
    JSON.stringify(['tiny.com']),
    JSON.stringify([]),
    1,
    1,
    now,
  );
}

describe('Gmail materializeFromDb', () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(':memory:');
    initSchema(db);
    ensureSchema(db);
    seedDb(db);
  });

  it('returns StructuredPage for entities passing the 3+/2+ gate', () => {
    const pages = materializeFromDb(db);
    const bob = pages.find(p => p.slug === 'people/bob-builder');
    expect(bob).toBeDefined();
    expect(bob!.title).toBe('Bob Builder');
  });

  it('excludes entities below the quality gate', () => {
    const pages = materializeFromDb(db);
    const tiny = pages.find(p => p.slug === 'companies/tiny-corp');
    expect(tiny).toBeUndefined();
  });

  it('includes email-source tag', () => {
    const pages = materializeFromDb(db);
    const bob = pages.find(p => p.slug === 'people/bob-builder');
    expect(bob!.tags).toContain('email-source');
  });

  it('includes has-email tag when entity has emails', () => {
    const pages = materializeFromDb(db);
    const bob = pages.find(p => p.slug === 'people/bob-builder');
    expect(bob!.tags).toContain('has-email');
  });

  it('frontmatter includes thread_count and event_count', () => {
    const pages = materializeFromDb(db);
    const bob = pages.find(p => p.slug === 'people/bob-builder');
    expect(bob!.frontmatter.thread_count).toBe(5);
    expect(bob!.frontmatter.event_count).toBe(3);
  });

  it('returns empty array when no entities pass gate', () => {
    const emptyDb = new Database(':memory:');
    initSchema(emptyDb);
    ensureSchema(emptyDb);
    expect(materializeFromDb(emptyDb)).toEqual([]);
  });
});

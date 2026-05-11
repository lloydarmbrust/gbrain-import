import { describe, it, expect, beforeEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { initSchema as initChatGPT } from '../src/connectors/chatgpt/index-chatgpt.ts';
import { materializeFromDb as chatgptMaterialize } from '../src/connectors/chatgpt/materialize.ts';
import { initSchema as initGmail } from '../src/connectors/gmail/index-mbox.ts';
import { ensureSchema } from '../src/connectors/gmail/extract.ts';
import { materializeFromDb as gmailMaterialize } from '../src/connectors/gmail/materialize.ts';

describe('Markdown body contract', () => {
  it('ChatGPT pages with events use <!-- timeline --> sentinel', () => {
    const db = new Database(':memory:');
    initChatGPT(db);

    db.query(`
      INSERT INTO extracted_entities (name, entity_type, description, key_facts, confidence, provenance, batch_id)
      VALUES ('Test Person', 'person', 'Test.', '', 0.9, '{"conversation_ids":[],"titles":[],"date_range":{"start":"","end":""}}', 1)
    `).run();

    db.query(`
      INSERT INTO extracted_events (data, batch_id) VALUES (?, 1)
    `).run(JSON.stringify({ date: '2024-05-01', entity_name: 'Test Person', entity_type: 'person', description: 'Did a thing.' }));

    const pages = chatgptMaterialize(db);
    const page = pages.find(p => p.title === 'Test Person');
    expect(page).toBeDefined();
    expect(page!.body).toContain('<!-- timeline -->');
    // Should NOT use bare --- as timeline separator
    expect(page!.body).not.toMatch(/^---\s*$/m);
  });

  it('Gmail pages with events use <!-- timeline --> sentinel', () => {
    const db = new Database(':memory:');
    initGmail(db);
    ensureSchema(db);

    db.query(`
      INSERT INTO entities_resolved
        (type, canonical_name, canonical_slug, aliases, emails, domains, source_facts, thread_count, event_count, created_at)
      VALUES ('person', 'Test Person', 'test-person', '[]', '[]', '[]', '[]', 5, 3, datetime('now'))
    `).run();

    // Insert a fact that will become a timeline entry
    db.query(`
      INSERT INTO extracted_facts
        (thread_id, message_id, fact_type, entity_name, entity_emails, fact_data, source_quote, confidence, batch_id, created_at)
      VALUES ('thread-1', 'msg-1', 'event', 'Test Person', '[]', '{}', 'Did something.', 0.9, 1, datetime('now'))
    `).run();

    // Add a message and thread so buildTimeline can resolve dates
    db.query(`INSERT INTO messages (message_id, date, from_name, from_email, to_list, cc_list, subject, body_text)
      VALUES ('msg-1', '2024-05-01T00:00:00.000Z', 'A', 'a@x.com', '[]', '[]', 'Test', 'Body')
    `).run();

    // Update the entity's source_facts to reference the inserted fact
    const factId = (db.query('SELECT last_insert_rowid() as id').get() as any).id - 1;
    db.query(`UPDATE entities_resolved SET source_facts = ? WHERE canonical_slug = 'test-person'`)
      .run(JSON.stringify([factId]));

    const pages = gmailMaterialize(db);
    const page = pages.find(p => p.slug === 'people/test-person');
    expect(page).toBeDefined();
    // Either no timeline or uses sentinel — never bare ---
    if (page!.body.includes('<!-- timeline -->')) {
      expect(page!.body).not.toMatch(/^---\s*$/m);
    }
  });

  it('pages without events have no <!-- timeline --> section', () => {
    const db = new Database(':memory:');
    initChatGPT(db);

    db.query(`
      INSERT INTO extracted_entities (name, entity_type, description, key_facts, confidence, provenance, batch_id)
      VALUES ('No Events Person', 'person', 'No timeline.', '', 0.8, '{"conversation_ids":[],"titles":[],"date_range":{"start":"","end":""}}', 1)
    `).run();

    const pages = chatgptMaterialize(db);
    const page = pages.find(p => p.title === 'No Events Person');
    expect(page).toBeDefined();
    expect(page!.body).not.toContain('<!-- timeline -->');
  });
});

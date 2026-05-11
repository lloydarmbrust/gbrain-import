import { describe, it, expect, beforeEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { initSchema as initChatGPT } from '../src/connectors/chatgpt/index-chatgpt.ts';
import { materializeFromDb as chatgptMaterialize } from '../src/connectors/chatgpt/materialize.ts';
import { initSchema as initGmail } from '../src/connectors/gmail/index-mbox.ts';
import { ensureSchema } from '../src/connectors/gmail/extract.ts';
import { materializeFromDb as gmailMaterialize } from '../src/connectors/gmail/materialize.ts';

describe('Slug collision between connectors', () => {
  it('chatgpt and gmail produce the same slug for the same name', () => {
    // Both connectors will produce people/alice-example — the CLI uses
    // sourcePrefix (connector name) to namespace them, preventing collision.

    const chatgptDb = new Database(':memory:');
    initChatGPT(chatgptDb);
    chatgptDb.query(`
      INSERT INTO extracted_entities (name, entity_type, description, key_facts, confidence, provenance, batch_id)
      VALUES ('Alice Example', 'person', 'From ChatGPT', '', 0.9, '{"conversation_ids":[],"titles":[],"date_range":{"start":"","end":""}}', 1)
    `).run();

    const gmailDb = new Database(':memory:');
    initGmail(gmailDb);
    ensureSchema(gmailDb);
    gmailDb.query(`
      INSERT INTO entities_resolved
        (type, canonical_name, canonical_slug, aliases, emails, domains, source_facts, thread_count, event_count, created_at)
      VALUES ('person', 'Alice Example', 'alice-example', '[]', '[]', '[]', '[]', 5, 3, datetime('now'))
    `).run();

    const chatgptPages = chatgptMaterialize(chatgptDb);
    const gmailPages = gmailMaterialize(gmailDb);

    const chatgptSlug = chatgptPages.find(p => p.title === 'Alice Example')?.slug;
    const gmailSlug = gmailPages.find(p => p.title === 'Alice Example')?.slug;

    // Both return the same un-prefixed slug
    expect(chatgptSlug).toBe('people/alice-example');
    expect(gmailSlug).toBe('people/alice-example');

    // The CLI wraps them in source-specific prefixes (gmail/, chatgpt/)
    // to prevent collisions when both are written to the same vault
  });
});

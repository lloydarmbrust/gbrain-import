import { Database } from 'bun:sqlite';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join, resolve, basename } from 'path';
import type { IndexOptions } from '../../core/types.ts';

const BATCH_SIZE = 20;

// ── Schema ──

export function initSchema(db: Database): void {
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('PRAGMA synchronous=NORMAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      conversation_id TEXT PRIMARY KEY,
      title TEXT,
      create_time REAL,
      update_time REAL,
      model TEXT,
      message_count INTEGER,
      user_message_count INTEGER,
      word_count INTEGER,
      is_archived INTEGER DEFAULT 0,
      is_starred INTEGER DEFAULT 0,
      source_file TEXT
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT,
      conversation_id TEXT,
      role TEXT,
      content TEXT,
      create_time REAL,
      PRIMARY KEY (id, conversation_id),
      FOREIGN KEY (conversation_id) REFERENCES conversations(conversation_id)
    );

    CREATE TABLE IF NOT EXISTS batches (
      batch_id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_ids TEXT,
      status TEXT DEFAULT 'pending',
      estimated_tokens INTEGER DEFAULT 0,
      error TEXT,
      created_at TEXT,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS extracted_entities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      entity_type TEXT,
      description TEXT,
      key_facts TEXT,
      confidence REAL,
      provenance TEXT,
      batch_id INTEGER
    );

    CREATE TABLE IF NOT EXISTS extracted_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      data TEXT,
      batch_id INTEGER
    );

    CREATE TABLE IF NOT EXISTS import_metadata (
      id INTEGER PRIMARY KEY,
      source_dir TEXT,
      import_date TEXT,
      total_conversations INTEGER,
      total_messages INTEGER,
      date_range_start TEXT,
      date_range_end TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_conv_create ON conversations(create_time);
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_batches_status ON batches(status);
    CREATE INDEX IF NOT EXISTS idx_entities_type ON extracted_entities(entity_type);
  `);
}

// ── Types ──

interface ChatGPTMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  create_time: number | null;
}

interface RawConversation {
  id: string;
  conversation_id?: string;
  title: string;
  create_time: number;
  update_time: number;
  default_model_slug?: string;
  is_archived?: boolean;
  is_starred?: boolean;
  mapping: Record<string, {
    message?: {
      id: string;
      author: { role: string };
      content: { parts?: any[]; content_type?: string };
      create_time?: number;
    };
  }>;
}

// ── Parsing ──

export function extractMessages(conversation: RawConversation): ChatGPTMessage[] {
  const messages: ChatGPTMessage[] = [];

  for (const [_nodeId, node] of Object.entries(conversation.mapping)) {
    const msg = node.message;
    if (!msg) continue;
    if (!msg.content?.parts) continue;

    const role = msg.author.role as ChatGPTMessage['role'];
    if (role === 'system') continue;

    const textParts = msg.content.parts
      .filter((p: any) => typeof p === 'string')
      .join('\n');

    if (!textParts.trim()) continue;

    messages.push({
      id: msg.id,
      role,
      content: textParts,
      create_time: msg.create_time || null,
    });
  }

  messages.sort((a, b) => (a.create_time || 0) - (b.create_time || 0));
  return messages;
}

function countWords(messages: ChatGPTMessage[]): number {
  return messages.reduce((sum, m) => sum + m.content.split(/\s+/).length, 0);
}

// ── Batch Creation ──

function createBatches(db: Database): number {
  const convIds = db.query(
    'SELECT conversation_id, word_count FROM conversations ORDER BY create_time ASC',
  ).all() as any[];

  let batchConvIds: string[] = [];
  let batchTokens = 0;
  let batchCount = 0;

  const insertBatchRow = db.prepare(`
    INSERT INTO batches (conversation_ids, status, estimated_tokens, created_at)
    VALUES (?, 'pending', ?, ?)
  `);

  const flushBatch = () => {
    if (batchConvIds.length === 0) return;
    insertBatchRow.run(JSON.stringify(batchConvIds), batchTokens, new Date().toISOString());
    batchConvIds = [];
    batchTokens = 0;
    batchCount++;
  };

  for (const conv of convIds) {
    const tokens = Math.ceil((conv.word_count || 100) * 1.3);
    if (batchConvIds.length >= BATCH_SIZE) flushBatch();
    batchConvIds.push(conv.conversation_id);
    batchTokens += tokens;
  }
  flushBatch();
  return batchCount;
}

// ── Main Entry Point ──

export async function indexChatGPT(
  inputPath: string,
  db: Database,
  opts: IndexOptions = {},
): Promise<{
  conversationCount: number;
  messageCount: number;
  batchCount: number;
  skipped: number;
  dateRange: { start: string; end: string };
}> {
  const absInput = resolve(inputPath);

  if (!existsSync(absInput)) {
    throw new Error(`Path not found: ${absInput}`);
  }

  initSchema(db);

  // Find conversation files — handle single file or directory
  let files: string[] = [];
  let inputDir = absInput;

  const b = basename(absInput).toLowerCase();
  if (b === 'conversations.json') {
    files = [absInput];
    inputDir = absInput.slice(0, absInput.lastIndexOf('/'));
  } else {
    files = readdirSync(absInput)
      .filter(f => (f.startsWith('conversations') && f.endsWith('.json')) || f === 'conversations.json')
      .sort()
      .map(f => join(absInput, f));
  }

  if (files.length === 0) {
    throw new Error(`No conversations*.json files found in ${absInput}`);
  }

  const insertConv = db.prepare(`
    INSERT OR IGNORE INTO conversations
    (conversation_id, title, create_time, update_time, model, message_count,
     user_message_count, word_count, is_archived, is_starred, source_file)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertMsg = db.prepare(`
    INSERT OR IGNORE INTO messages (id, conversation_id, role, content, create_time)
    VALUES (?, ?, ?, ?, ?)
  `);

  let totalConversations = 0;
  let totalMessages = 0;
  let skipped = 0;
  let earliest = Infinity;
  let latest = 0;

  for (const filePath of files) {
    const fileName = filePath.split('/').pop()!;
    const raw = readFileSync(filePath, 'utf-8');
    const conversations: RawConversation[] = JSON.parse(raw);

    const insertBatch = db.transaction((convs: RawConversation[]) => {
      for (const conv of convs) {
        const convId = conv.conversation_id || conv.id;
        if (!convId) { skipped++; continue; }

        const messages = extractMessages(conv);
        if (messages.length === 0) { skipped++; continue; }

        const userMessages = messages.filter(m => m.role === 'user');
        const words = countWords(messages);

        insertConv.run(
          convId,
          conv.title || '(untitled)',
          conv.create_time,
          conv.update_time,
          conv.default_model_slug || null,
          messages.length,
          userMessages.length,
          words,
          conv.is_archived ? 1 : 0,
          conv.is_starred ? 1 : 0,
          fileName,
        );

        for (const msg of messages) {
          insertMsg.run(msg.id, convId, msg.role, msg.content, msg.create_time);
        }

        totalConversations++;
        totalMessages += messages.length;
        if (conv.create_time < earliest) earliest = conv.create_time;
        if (conv.update_time > latest) latest = conv.update_time;
      }
    });

    insertBatch(conversations);
  }

  const batchCount = createBatches(db);

  const dateStart = earliest === Infinity ? new Date().toISOString() : new Date(earliest * 1000).toISOString();
  const dateEnd = latest === 0 ? new Date().toISOString() : new Date(latest * 1000).toISOString();

  db.query(`
    INSERT OR REPLACE INTO import_metadata
      (id, source_dir, import_date, total_conversations, total_messages, date_range_start, date_range_end)
    VALUES (1, ?, ?, ?, ?, ?, ?)
  `).run(
    absInput,
    new Date().toISOString(),
    totalConversations,
    totalMessages,
    dateStart,
    dateEnd,
  );

  if (!opts.quiet) {
    process.stderr.write(
      `Indexed ${totalConversations} conversations, ${totalMessages} messages, ${batchCount} batches\n`,
    );
  }

  return {
    conversationCount: totalConversations,
    messageCount: totalMessages,
    batchCount,
    skipped,
    dateRange: { start: dateStart.slice(0, 10), end: dateEnd.slice(0, 10) },
  };
}

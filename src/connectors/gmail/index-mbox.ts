import { Database } from 'bun:sqlite';
import { existsSync, statSync, createReadStream } from 'fs';
import { createInterface } from 'readline';
import { createHash } from 'crypto';
import { simpleParser } from 'mailparser';
import type { IndexOptions } from '../../core/types.ts';

const BATCH_SIZE = 200;
const BATCH_TOKEN_LIMIT = 80_000;

// ── Validation ──

export function validateMbox(filePath: string): { valid: boolean; error?: string } {
  if (!existsSync(filePath)) return { valid: false, error: 'not_found' };
  const buf = Buffer.alloc(100);
  const fd = require('fs').openSync(filePath, 'r');
  try {
    const n = require('fs').readSync(fd, buf, 0, 100, 0);
    const firstLine = buf.toString('utf-8', 0, Math.min(n, 100));
    if (!firstLine.startsWith('From ')) return { valid: false, error: 'not_mbox' };
  } finally {
    require('fs').closeSync(fd);
  }
  return { valid: true };
}

// ── Streaming Mbox Splitter ──

export async function* streamMbox(filePath: string): AsyncGenerator<string> {
  const stream = createReadStream(filePath, { encoding: 'utf-8' });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let current: string[] = [];
  for await (const line of rl) {
    if (line.startsWith('From ') && current.length > 0) {
      yield current.join('\n');
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) yield current.join('\n');
}

// ── Schema ──

export function initSchema(db: Database): void {
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('PRAGMA synchronous=NORMAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      message_id TEXT PRIMARY KEY,
      in_reply_to TEXT,
      refs TEXT,
      date TEXT,
      from_name TEXT,
      from_email TEXT,
      to_list TEXT,
      cc_list TEXT,
      subject TEXT,
      body_text TEXT,
      body_html TEXT,
      labels TEXT,
      attachment_count INTEGER DEFAULT 0,
      attachment_meta TEXT,
      raw_size_bytes INTEGER DEFAULT 0,
      thread_id TEXT
    );

    CREATE TABLE IF NOT EXISTS threads (
      thread_id TEXT PRIMARY KEY,
      message_ids TEXT,
      date_start TEXT,
      date_end TEXT,
      participants TEXT,
      subject TEXT,
      message_count INTEGER
    );

    CREATE TABLE IF NOT EXISTS batches (
      batch_id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_ids TEXT,
      status TEXT DEFAULT 'pending',
      estimated_tokens INTEGER DEFAULT 0,
      error TEXT,
      created_at TEXT,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS import_metadata (
      id INTEGER PRIMARY KEY,
      account TEXT,
      source_file TEXT,
      import_date TEXT,
      date_range_start TEXT,
      date_range_end TEXT,
      message_count INTEGER,
      thread_count INTEGER,
      checksum TEXT
    );

    CREATE TABLE IF NOT EXISTS extracted_people (
      id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT, batch_id INTEGER
    );
    CREATE TABLE IF NOT EXISTS extracted_companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT, batch_id INTEGER
    );
    CREATE TABLE IF NOT EXISTS extracted_projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT, batch_id INTEGER
    );
    CREATE TABLE IF NOT EXISTS extracted_ideas (
      id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT, batch_id INTEGER
    );
    CREATE TABLE IF NOT EXISTS extracted_concepts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT, batch_id INTEGER
    );
    CREATE TABLE IF NOT EXISTS extracted_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT, batch_id INTEGER
    );

    CREATE TABLE IF NOT EXISTS identity_map (
      raw_name TEXT, raw_email TEXT, canonical_slug TEXT, canonical_name TEXT,
      entity_type TEXT, merge_rationale TEXT, PRIMARY KEY (raw_name, raw_email)
    );

    CREATE TABLE IF NOT EXISTS resolved_entities (
      canonical_slug TEXT PRIMARY KEY, canonical_name TEXT, entity_type TEXT,
      directory TEXT, merged_from TEXT, confidence REAL
    );

    CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id);
    CREATE INDEX IF NOT EXISTS idx_messages_date ON messages(date);
    CREATE INDEX IF NOT EXISTS idx_batches_status ON batches(status);
  `);
}

// ── Message Parsing ──

interface Participant {
  name: string;
  email: string;
}

interface ParsedMessage {
  message_id: string;
  in_reply_to: string | null;
  references: string[];
  date: string;
  from_name: string;
  from_email: string;
  to: Participant[];
  cc: Participant[];
  subject: string;
  body_text: string;
  body_html: string | null;
  labels: string[];
  attachment_count: number;
  attachment_meta: { filename: string; content_type: string; size_bytes: number }[];
  raw_size_bytes: number;
}

export async function parseMessage(raw: string): Promise<ParsedMessage | null> {
  try {
    const parsed = await simpleParser(raw);
    const messageId = parsed.messageId?.replace(/[<>]/g, '') || '';
    if (!messageId) return null;

    const extractParticipants = (addr: any): Participant[] => {
      if (!addr) return [];
      const list = Array.isArray(addr.value) ? addr.value : [addr.value];
      return list.filter(Boolean).map((a: any) => ({
        name: a.name || '',
        email: (a.address || '').toLowerCase(),
      }));
    };

    const references = parsed.references
      ? (Array.isArray(parsed.references) ? parsed.references : [parsed.references])
          .map((r: string) => r.replace(/[<>]/g, ''))
      : [];

    const attachments = (parsed.attachments || []).map(a => ({
      filename: a.filename || 'unnamed',
      content_type: a.contentType || 'application/octet-stream',
      size_bytes: a.size || 0,
    }));

    return {
      message_id: messageId,
      in_reply_to: parsed.inReplyTo?.replace(/[<>]/g, '') || null,
      references,
      date: parsed.date?.toISOString() || new Date(0).toISOString(),
      from_name: extractParticipants(parsed.from)[0]?.name || '',
      from_email: extractParticipants(parsed.from)[0]?.email || '',
      to: extractParticipants(parsed.to),
      cc: extractParticipants(parsed.cc),
      subject: parsed.subject || '(no subject)',
      body_text: parsed.text || '',
      body_html: parsed.html || null,
      labels: parsed.headers?.get('x-gmail-labels')?.toString().split(',').map(l => l.trim()) || [],
      attachment_count: attachments.length,
      attachment_meta: attachments,
      raw_size_bytes: raw.length,
    };
  } catch {
    return null;
  }
}

// ── Thread Reconstruction ──

export function reconstructThreads(db: Database): void {
  const messages = db.query('SELECT message_id, in_reply_to, refs, date FROM messages ORDER BY date ASC').all() as any[];
  const threadMap = new Map<string, string>();

  for (const msg of messages) {
    const refs: string[] = msg.refs ? JSON.parse(msg.refs) : [];
    let existingThreadId: string | null = null;
    if (msg.in_reply_to && threadMap.has(msg.in_reply_to)) {
      existingThreadId = threadMap.get(msg.in_reply_to)!;
    }
    if (!existingThreadId) {
      for (const ref of refs) {
        if (threadMap.has(ref)) { existingThreadId = threadMap.get(ref)!; break; }
      }
    }
    const threadId = existingThreadId || msg.message_id;
    threadMap.set(msg.message_id, threadId);
    db.query('UPDATE messages SET thread_id = ? WHERE message_id = ?').run(threadId, msg.message_id);
  }

  const threadGroups = new Map<string, string[]>();
  for (const [msgId, threadId] of threadMap) {
    if (!threadGroups.has(threadId)) threadGroups.set(threadId, []);
    threadGroups.get(threadId)!.push(msgId);
  }

  const insertThread = db.prepare(`
    INSERT OR REPLACE INTO threads (thread_id, message_ids, date_start, date_end, participants, subject, message_count)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  for (const [threadId, msgIds] of threadGroups) {
    const msgs = db.query(
      `SELECT message_id, date, from_name, from_email, to_list, cc_list, subject
       FROM messages WHERE message_id IN (${msgIds.map(() => '?').join(',')})
       ORDER BY date ASC`,
    ).all(...msgIds) as any[];
    if (msgs.length === 0) continue;

    const participants = new Map<string, Participant>();
    for (const m of msgs) {
      const addP = (p: Participant) => { if (p.email) participants.set(p.email, p); };
      addP({ name: m.from_name, email: m.from_email });
      for (const p of (JSON.parse(m.to_list || '[]') as Participant[])) addP(p);
      for (const p of (JSON.parse(m.cc_list || '[]') as Participant[])) addP(p);
    }

    insertThread.run(
      threadId,
      JSON.stringify(msgIds),
      msgs[0].date,
      msgs[msgs.length - 1].date,
      JSON.stringify([...participants.values()]),
      msgs[0].subject,
      msgs.length,
    );
  }
}

// ── Batch Creation ──

export function createBatches(db: Database): number {
  const threads = db.query(
    'SELECT thread_id, message_count, subject FROM threads ORDER BY date_start ASC',
  ).all() as any[];

  let batchThreadIds: string[] = [];
  let batchTokens = 0;
  let batchCount = 0;

  const insertBatch = db.prepare(`
    INSERT INTO batches (thread_ids, status, estimated_tokens, created_at)
    VALUES (?, 'pending', ?, ?)
  `);

  const flushBatch = () => {
    if (batchThreadIds.length === 0) return;
    insertBatch.run(JSON.stringify(batchThreadIds), batchTokens, new Date().toISOString());
    batchThreadIds = [];
    batchTokens = 0;
    batchCount++;
  };

  for (const thread of threads) {
    const estimatedTokens = Math.max(200, (thread.message_count || 1) * 300 + (thread.subject?.length || 0));
    if (batchThreadIds.length >= BATCH_SIZE || (batchTokens + estimatedTokens > BATCH_TOKEN_LIMIT && batchThreadIds.length > 0)) {
      flushBatch();
    }
    batchThreadIds.push(thread.thread_id);
    batchTokens += estimatedTokens;
  }
  flushBatch();
  return batchCount;
}

// ── Main Entry Point ──

/**
 * Index an .mbox file into the provided SQLite database.
 * Unlike the original, this accepts an already-opened DB
 * and does not manage filesystem paths.
 */
export async function indexMbox(
  mboxPath: string,
  db: Database,
  opts: IndexOptions = {},
): Promise<{ messageCount: number; threadCount: number; batchCount: number; duplicatesSkipped: number; parseErrors: number }> {
  const validation = validateMbox(mboxPath);
  if (!validation.valid) {
    throw new Error(
      validation.error === 'not_found'
        ? `File not found: ${mboxPath}`
        : `Not a valid mbox file: ${mboxPath}`,
    );
  }

  initSchema(db);

  const headerBuf = Buffer.alloc(10000);
  const headerFd = require('fs').openSync(mboxPath, 'r');
  let headerRead = 0;
  try {
    headerRead = require('fs').readSync(headerFd, headerBuf, 0, 10000, 0);
  } finally {
    require('fs').closeSync(headerFd);
  }
  const checksum = createHash('sha256').update(headerBuf.toString('utf-8', 0, headerRead)).digest('hex');

  let messageCount = 0;
  let duplicatesSkipped = 0;
  let parseErrors = 0;

  const insertMsg = db.prepare(`
    INSERT OR IGNORE INTO messages
    (message_id, in_reply_to, refs, date, from_name, from_email, to_list, cc_list,
     subject, body_text, body_html, labels, attachment_count, attachment_meta, raw_size_bytes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const CHUNK_SIZE = 500;
  let chunk: ParsedMessage[] = [];

  const insertMany = db.transaction((msgs: ParsedMessage[]) => {
    for (const msg of msgs) {
      const result = insertMsg.run(
        msg.message_id, msg.in_reply_to, JSON.stringify(msg.references),
        msg.date, msg.from_name, msg.from_email,
        JSON.stringify(msg.to), JSON.stringify(msg.cc),
        msg.subject, msg.body_text, msg.body_html,
        JSON.stringify(msg.labels), msg.attachment_count,
        JSON.stringify(msg.attachment_meta), msg.raw_size_bytes,
      );
      if (result.changes === 0) duplicatesSkipped++;
      else messageCount++;
    }
  });

  for await (const rawMsg of streamMbox(mboxPath)) {
    const parsed = await parseMessage(rawMsg);
    if (parsed) {
      chunk.push(parsed);
      if (chunk.length >= CHUNK_SIZE) { insertMany(chunk); chunk = []; }
    } else {
      parseErrors++;
    }
  }
  if (chunk.length > 0) insertMany(chunk);

  reconstructThreads(db);
  const batchCount = createBatches(db);

  const threadCount = (db.query('SELECT COUNT(*) as cnt FROM threads').get() as any).cnt;
  const dates = db.query('SELECT MIN(date) as min_date, MAX(date) as max_date FROM messages').get() as any;

  db.query(`
    INSERT OR REPLACE INTO import_metadata
      (id, account, source_file, import_date, date_range_start, date_range_end, message_count, thread_count, checksum)
    VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    opts.account || mboxPath,
    mboxPath,
    new Date().toISOString(),
    dates.min_date || '',
    dates.max_date || '',
    messageCount,
    threadCount,
    checksum,
  );

  if (!opts.quiet) {
    process.stderr.write(`Indexed ${messageCount} messages, ${threadCount} threads, ${batchCount} batches\n`);
  }

  return { messageCount, threadCount, batchCount, duplicatesSkipped, parseErrors };
}

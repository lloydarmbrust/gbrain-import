import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { existsSync, writeFileSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { GmailConnector } from '../../src/connectors/gmail/index.ts';

const TMP = join(import.meta.dir, '../fixtures/gmail-detect');

beforeAll(() => {
  mkdirSync(TMP, { recursive: true });
  // Create a valid mbox file (starts with "From ")
  writeFileSync(join(TMP, 'Mail.mbox'), 'From foo@example.com Mon Jan  1 00:00:00 2024\n');
  // Create a directory with a conversations.json (should NOT be detected as gmail)
  mkdirSync(join(TMP, 'chatgpt-dir'), { recursive: true });
  writeFileSync(join(TMP, 'chatgpt-dir/conversations.json'), '[]');
});

afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});

describe('GmailConnector.detect', () => {
  const connector = new GmailConnector();

  it('detects a valid .mbox file', () => {
    expect(connector.detect(join(TMP, 'Mail.mbox'))).toBe(true);
  });

  it('returns false for empty path', () => {
    expect(connector.detect('')).toBe(false);
  });

  it('returns false for non-existent path', () => {
    expect(connector.detect('/tmp/nonexistent-abc123.mbox')).toBe(false);
  });

  it('returns false for a directory with no mbox files', () => {
    expect(connector.detect(join(TMP, 'chatgpt-dir'))).toBe(false);
  });

  it('name is gmail', () => {
    expect(connector.name).toBe('gmail');
  });
});

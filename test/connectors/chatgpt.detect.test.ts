import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { writeFileSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { ChatGPTConnector } from '../../src/connectors/chatgpt/index.ts';

const TMP = join(import.meta.dir, '../fixtures/chatgpt-detect');

beforeAll(() => {
  mkdirSync(TMP, { recursive: true });
  writeFileSync(join(TMP, 'conversations.json'), '[]');
  mkdirSync(join(TMP, 'multi'), { recursive: true });
  writeFileSync(join(TMP, 'multi/conversations-2024-01.json'), '[]');
  writeFileSync(join(TMP, 'multi/conversations-2024-02.json'), '[]');
  mkdirSync(join(TMP, 'empty-dir'), { recursive: true });
});

afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});

describe('ChatGPTConnector.detect', () => {
  const connector = new ChatGPTConnector();

  it('detects a single conversations.json file', () => {
    expect(connector.detect(join(TMP, 'conversations.json'))).toBe(true);
  });

  it('detects a directory with conversations-*.json files', () => {
    expect(connector.detect(join(TMP, 'multi'))).toBe(true);
  });

  it('returns false for empty directory', () => {
    expect(connector.detect(join(TMP, 'empty-dir'))).toBe(false);
  });

  it('returns false for empty path', () => {
    expect(connector.detect('')).toBe(false);
  });

  it('returns false for non-existent path', () => {
    expect(connector.detect('/tmp/nope-abc123')).toBe(false);
  });

  it('name is chatgpt', () => {
    expect(connector.name).toBe('chatgpt');
  });
});

import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { existsSync, readFileSync, rmSync, mkdirSync } from 'fs';
import { join } from 'path';
import { ObsidianAdapter } from '../../src/adapters/obsidian/index.ts';
import type { StructuredPage } from '../../src/core/types.ts';

const TMP = join(import.meta.dir, '../fixtures/obsidian-test-vault');

const samplePages: StructuredPage[] = [
  {
    slug: 'people/alice-example',
    title: 'Alice Example',
    body: 'A notable person.',
    tags: ['person', 'email-source'],
    links: ['companies/acme-corp'],
    frontmatter: { type: 'person', source: 'email-archive', thread_count: 5 },
  },
  {
    slug: 'companies/acme-corp',
    title: 'Acme Corp',
    body: 'Makes everything.',
    tags: ['company', 'email-source'],
    links: [],
    frontmatter: { type: 'company', source: 'email-archive', thread_count: 3 },
  },
];

beforeEach(() => {
  mkdirSync(TMP, { recursive: true });
});

afterEach(() => {
  rmSync(TMP, { recursive: true, force: true });
});

describe('ObsidianAdapter', () => {
  it('writes markdown files at expected paths', async () => {
    const adapter = new ObsidianAdapter({ vaultPath: TMP, quiet: true });
    await adapter.write(samplePages);

    expect(existsSync(join(TMP, 'people/alice-example.md'))).toBe(true);
    expect(existsSync(join(TMP, 'companies/acme-corp.md'))).toBe(true);
  });

  it('applies sourcePrefix to file paths', async () => {
    const adapter = new ObsidianAdapter({ vaultPath: TMP, sourcePrefix: 'gmail', quiet: true });
    await adapter.write(samplePages);

    expect(existsSync(join(TMP, 'gmail/people/alice-example.md'))).toBe(true);
  });

  it('includes frontmatter in output', async () => {
    const adapter = new ObsidianAdapter({ vaultPath: TMP, quiet: true });
    await adapter.write(samplePages);

    const content = readFileSync(join(TMP, 'people/alice-example.md'), 'utf-8');
    expect(content).toContain('---');
    expect(content).toContain('type: "person"');
  });

  it('includes body in output', async () => {
    const adapter = new ObsidianAdapter({ vaultPath: TMP, quiet: true });
    await adapter.write(samplePages);

    const content = readFileSync(join(TMP, 'people/alice-example.md'), 'utf-8');
    expect(content).toContain('A notable person.');
  });

  it('includes links section when links exist', async () => {
    const adapter = new ObsidianAdapter({ vaultPath: TMP, quiet: true });
    await adapter.write(samplePages);

    const content = readFileSync(join(TMP, 'people/alice-example.md'), 'utf-8');
    expect(content).toContain('[[companies/acme-corp]]');
  });

  it('dry-run does not create files', async () => {
    const adapter = new ObsidianAdapter({ vaultPath: TMP, dryRun: true, quiet: true });
    await adapter.write(samplePages);

    expect(existsSync(join(TMP, 'people/alice-example.md'))).toBe(false);
  });

  it('creates subdirectories as needed', async () => {
    const adapter = new ObsidianAdapter({ vaultPath: TMP, quiet: true });
    const deepPage: StructuredPage = {
      slug: 'projects/2024/alpha',
      title: 'Alpha Project',
      body: 'Deep path test.',
      tags: ['project'],
      links: [],
      frontmatter: {},
    };
    await adapter.write([deepPage]);
    expect(existsSync(join(TMP, 'projects/2024/alpha.md'))).toBe(true);
  });
});

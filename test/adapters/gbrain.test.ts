import { describe, it, expect } from 'bun:test';
import { GBrainAdapter } from '../../src/adapters/gbrain/index.ts';
import type { StructuredPage } from '../../src/core/types.ts';

const samplePages: StructuredPage[] = [
  {
    slug: 'people/alice-example',
    title: 'Alice Example',
    body: 'A notable person.',
    tags: ['person'],
    links: ['companies/acme-corp'],
    frontmatter: { type: 'person' },
  },
  {
    slug: 'companies/acme-corp',
    title: 'Acme Corp',
    body: 'Makes widgets.',
    tags: ['company'],
    links: [],
    frontmatter: { type: 'company' },
  },
];

function makeMockClient() {
  const written: Record<string, any> = {};
  const links: { from_slug: string; to_slug: string }[][] = [];

  return {
    written,
    links,
    async putPage(args: any) {
      written[args.slug] = args;
    },
    async addLinksBatch(batch: any[]) {
      links.push(batch);
    },
    async getPage(_slug: string) {
      return null;
    },
  };
}

describe('GBrainAdapter', () => {
  it('calls putPage for each page', async () => {
    const client = makeMockClient();
    const adapter = new GBrainAdapter({ client, quiet: true });
    await adapter.write(samplePages);

    expect(Object.keys(client.written)).toHaveLength(2);
    expect(client.written['people/alice-example']).toBeDefined();
    expect(client.written['companies/acme-corp']).toBeDefined();
  });

  it('applies sourcePrefix to slugs', async () => {
    const client = makeMockClient();
    const adapter = new GBrainAdapter({ client, sourcePrefix: 'gmail', quiet: true });
    await adapter.write(samplePages);

    expect(client.written['gmail/people/alice-example']).toBeDefined();
    expect(client.written['gmail/companies/acme-corp']).toBeDefined();
  });

  it('calls addLinksBatch with edges', async () => {
    const client = makeMockClient();
    const adapter = new GBrainAdapter({ client, quiet: true });
    await adapter.write(samplePages);

    expect(client.links.length).toBeGreaterThan(0);
    const allLinks = client.links.flat();
    expect(allLinks).toContainEqual({
      from_slug: 'people/alice-example',
      to_slug: 'companies/acme-corp',
    });
  });

  it('dry-run skips putPage', async () => {
    const client = makeMockClient();
    const adapter = new GBrainAdapter({ client, dryRun: true, quiet: true });
    await adapter.write(samplePages);

    expect(Object.keys(client.written)).toHaveLength(0);
  });

  it('merges body when existing page found', async () => {
    const client = makeMockClient();
    // Override getPage to return existing content
    client.getPage = async (slug: string) => {
      if (slug === 'people/alice-example') return { body: 'Old body.' };
      return null;
    };
    const adapter = new GBrainAdapter({ client, quiet: true });
    await adapter.write([samplePages[0]]);

    const written = client.written['people/alice-example'];
    expect(written.body).toContain('Old body.');
    expect(written.body).toContain('A notable person.');
  });

  it('works without addLinksBatch on client', async () => {
    const client = {
      written: {} as Record<string, any>,
      async putPage(args: any) { this.written[args.slug] = args; },
      async getPage() { return null; },
    };
    const adapter = new GBrainAdapter({ client, quiet: true });
    // Should not throw even without addLinksBatch
    await expect(adapter.write(samplePages)).resolves.toBeUndefined();
    expect(Object.keys(client.written)).toHaveLength(2);
  });
});

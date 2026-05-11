import type { OutputAdapter, StructuredPage } from '../../core/types.ts';

const CHUNK_SIZE = 100;

interface GBrainClient {
  putPage(args: { slug: string; title: string; body: string; tags?: string[]; frontmatter?: Record<string, unknown> }): Promise<unknown>;
  addLinksBatch?(links: { from_slug: string; to_slug: string }[]): Promise<unknown>;
  getPage?(slug: string): Promise<{ body?: string } | null>;
}

export class GBrainAdapter implements OutputAdapter {
  private client: GBrainClient;
  private sourcePrefix: string;
  private dryRun: boolean;
  private quiet: boolean;

  constructor(options: {
    client: GBrainClient;
    sourcePrefix?: string;
    dryRun?: boolean;
    quiet?: boolean;
  }) {
    this.client = options.client;
    this.sourcePrefix = options.sourcePrefix || '';
    this.dryRun = options.dryRun ?? false;
    this.quiet = options.quiet ?? false;
  }

  private prefixedSlug(slug: string): string {
    return this.sourcePrefix ? `${this.sourcePrefix}/${slug}` : slug;
  }

  async write(pages: StructuredPage[]): Promise<void> {
    // Pass 1: write all pages
    let written = 0;
    let skipped = 0;

    for (let i = 0; i < pages.length; i += CHUNK_SIZE) {
      const chunk = pages.slice(i, i + CHUNK_SIZE);

      for (const page of chunk) {
        const slug = this.prefixedSlug(page.slug);

        if (this.dryRun) {
          if (!this.quiet) process.stderr.write(`[dry-run] would write: ${slug}\n`);
          written++;
          continue;
        }

        try {
          // Merge on collision: read existing body and prepend it
          let body = page.body;
          if (this.client.getPage) {
            const existing = await this.client.getPage(slug);
            if (existing?.body) {
              body = `${existing.body}\n\n${page.body}`.trim();
            }
          }

          await this.client.putPage({
            slug,
            title: page.title,
            body,
            tags: page.tags,
            frontmatter: page.frontmatter,
          });
          written++;
        } catch (err: any) {
          if (!this.quiet) {
            process.stderr.write(`[gbrain] failed to write ${slug}: ${err.message}\n`);
          }
          skipped++;
        }
      }
    }

    if (!this.quiet) {
      process.stderr.write(`[gbrain] wrote ${written} pages, skipped ${skipped}\n`);
    }

    // Pass 2: write all links
    if (this.dryRun || !this.client.addLinksBatch) return;

    const allLinks: { from_slug: string; to_slug: string }[] = [];
    for (const page of pages) {
      const fromSlug = this.prefixedSlug(page.slug);
      for (const toSlug of page.links) {
        allLinks.push({ from_slug: fromSlug, to_slug: this.prefixedSlug(toSlug) });
      }
    }

    if (allLinks.length === 0) return;

    for (let i = 0; i < allLinks.length; i += CHUNK_SIZE) {
      const chunk = allLinks.slice(i, i + CHUNK_SIZE);
      try {
        await this.client.addLinksBatch(chunk);
      } catch (err: any) {
        if (!this.quiet) {
          process.stderr.write(`[gbrain] addLinksBatch failed: ${err.message}\n`);
        }
      }
    }

    if (!this.quiet) {
      process.stderr.write(`[gbrain] linked ${allLinks.length} edges\n`);
    }
  }
}

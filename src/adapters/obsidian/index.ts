import { mkdirSync, writeFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import type { OutputAdapter, StructuredPage } from '../../core/types.ts';

export class ObsidianAdapter implements OutputAdapter {
  private vaultPath: string;
  private sourcePrefix: string;
  private dryRun: boolean;
  private quiet: boolean;

  constructor(options: {
    vaultPath: string;
    sourcePrefix?: string;
    dryRun?: boolean;
    quiet?: boolean;
  }) {
    this.vaultPath = options.vaultPath;
    this.sourcePrefix = options.sourcePrefix || '';
    this.dryRun = options.dryRun ?? false;
    this.quiet = options.quiet ?? false;
  }

  private slugToPath(slug: string): string {
    const prefixed = this.sourcePrefix ? `${this.sourcePrefix}/${slug}` : slug;
    return join(this.vaultPath, `${prefixed}.md`);
  }

  private buildFrontmatter(page: StructuredPage): string {
    const fm = page.frontmatter;
    const lines = ['---'];
    for (const [key, val] of Object.entries(fm)) {
      if (Array.isArray(val)) {
        lines.push(`${key}:`);
        for (const item of val) lines.push(`  - ${item}`);
      } else if (val !== null && val !== undefined) {
        lines.push(`${key}: ${JSON.stringify(val)}`);
      }
    }
    if (page.tags.length > 0) {
      lines.push('tags:');
      for (const tag of page.tags) lines.push(`  - ${tag}`);
    }
    lines.push('---');
    return lines.join('\n');
  }

  private buildLinks(page: StructuredPage): string {
    if (page.links.length === 0) return '';
    const lines = ['', '## Links', ''];
    for (const link of page.links) {
      const prefixed = this.sourcePrefix ? `${this.sourcePrefix}/${link}` : link;
      lines.push(`- [[${prefixed}]]`);
    }
    return lines.join('\n');
  }

  async write(pages: StructuredPage[]): Promise<void> {
    let written = 0;
    let skipped = 0;

    for (const page of pages) {
      const filePath = this.slugToPath(page.slug);

      if (this.dryRun) {
        if (!this.quiet) process.stderr.write(`[dry-run] would write: ${filePath}\n`);
        written++;
        continue;
      }

      try {
        const dir = dirname(filePath);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

        const frontmatter = this.buildFrontmatter(page);
        const linksSection = this.buildLinks(page);
        const content = `${frontmatter}\n\n# ${page.title}\n\n${page.body}${linksSection}\n`;

        writeFileSync(filePath, content, 'utf-8');
        written++;
      } catch (err: any) {
        if (!this.quiet) {
          process.stderr.write(`[obsidian] failed to write ${filePath}: ${err.message}\n`);
        }
        skipped++;
      }
    }

    if (!this.quiet) {
      process.stderr.write(`[obsidian] wrote ${written} files, skipped ${skipped}\n`);
    }
  }
}

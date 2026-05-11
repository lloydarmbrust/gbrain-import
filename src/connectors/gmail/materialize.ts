import { Database } from 'bun:sqlite';
import type { StructuredPage } from '../../core/types.ts';
import { slugify } from '../../core/utils.ts';

export const DEEP_MIN_THREADS = 3;
export const DEEP_MIN_EVENTS = 2;

function passesGate(entity: { thread_count: number; event_count: number }): boolean {
  return entity.thread_count >= DEEP_MIN_THREADS && entity.event_count >= DEEP_MIN_EVENTS;
}

/**
 * Build timeline section from extracted_facts for this entity.
 * Uses the entities_resolved.source_facts JSON array to find relevant facts.
 */
function buildTimeline(db: Database, entity: any): string[] {
  const factIds: number[] = entity.source_facts ? JSON.parse(entity.source_facts) : [];
  if (factIds.length === 0) return [];

  const placeholders = factIds.map(() => '?').join(',');
  const facts = db.query(
    `SELECT f.fact_type, f.source_quote, f.entity_name,
            COALESCE(m.date, t.date_start) as date
       FROM extracted_facts f
       LEFT JOIN messages m ON m.message_id = f.message_id
       LEFT JOIN threads t ON t.thread_id = f.thread_id
      WHERE f.id IN (${placeholders})
        AND f.fact_type IN ('event', 'decision', 'commitment')
      ORDER BY date ASC`,
  ).all(...factIds) as any[];

  return facts
    .filter(f => f.date)
    .map(f => `- **${f.date.slice(0, 10)}** — ${f.source_quote || f.entity_name || f.fact_type}`);
}

/**
 * Build key quotes section from source facts.
 */
function buildQuotes(db: Database, entity: any): string[] {
  const factIds: number[] = entity.source_facts ? JSON.parse(entity.source_facts) : [];
  if (factIds.length === 0) return [];

  const placeholders = factIds.map(() => '?').join(',');
  const facts = db.query(
    `SELECT source_quote, entity_name,
            COALESCE(m.date, t.date_start) as date
       FROM extracted_facts f
       LEFT JOIN messages m ON m.message_id = f.message_id
       LEFT JOIN threads t ON t.thread_id = f.thread_id
      WHERE f.id IN (${placeholders})
        AND f.fact_type = 'quote'
        AND source_quote IS NOT NULL
        AND source_quote != ''
      LIMIT 5`,
  ).all(...factIds) as any[];

  return facts.map(f => `> ${f.source_quote}\n> ... ${f.date?.slice(0, 10) || ''}`);
}

/**
 * Read all entities from entities_resolved and return StructuredPage[].
 * Only entities that pass the 3+/2+ quality gate are materialized.
 *
 * Pure: no filesystem writes, no side effects.
 */
export function materializeFromDb(db: Database): StructuredPage[] {
  const entities = db.query(`
    SELECT id, type, canonical_name, canonical_slug, aliases, emails, domains,
           source_facts, thread_count, event_count
      FROM entities_resolved
     ORDER BY thread_count DESC, canonical_name
  `).all() as any[];

  const pages: StructuredPage[] = [];

  for (const e of entities) {
    if (!passesGate(e)) continue;

    const aliases: string[] = e.aliases ? JSON.parse(e.aliases) : [];
    const emails: string[] = e.emails ? JSON.parse(e.emails) : [];
    const domains: string[] = e.domains ? JSON.parse(e.domains) : [];

    const directory = e.type === 'person' ? 'people'
      : e.type === 'company' ? 'companies'
      : 'projects';
    const slug = `${directory}/${e.canonical_slug}`;

    const timelineLines = buildTimeline(db, e);
    const quoteLines = buildQuotes(db, e);

    const bodyLines: string[] = [];

    if (quoteLines.length > 0) {
      bodyLines.push('## Key quotes', '', ...quoteLines, '');
    }

    if (timelineLines.length > 0) {
      bodyLines.push('<!-- timeline -->', '', ...timelineLines, '');
    }

    const body = bodyLines.join('\n');

    const tags: string[] = [e.type, 'email-source'];
    if (emails.length > 0) tags.push('has-email');

    const links: string[] = [];
    // For people: link to their company if resolvable
    // (defer deep cross-linking to a future pass; keep materialize() pure for now)

    const frontmatter: Record<string, unknown> = {
      type: e.type,
      canonical_name: e.canonical_name,
      slug,
      source: 'email-archive',
      thread_count: e.thread_count,
      event_count: e.event_count,
    };
    if (aliases.length > 0) frontmatter.aliases = aliases;
    if (emails.length > 0) frontmatter.emails = emails;
    if (domains.length > 0) frontmatter.domains = domains;

    pages.push({
      slug,
      title: e.canonical_name,
      body,
      tags,
      links,
      frontmatter,
    });
  }

  return pages;
}

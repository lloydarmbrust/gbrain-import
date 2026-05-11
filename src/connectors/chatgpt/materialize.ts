import { Database } from 'bun:sqlite';
import type { StructuredPage } from '../../core/types.ts';
import { slugify } from '../../core/utils.ts';

type EntityType = 'person' | 'company' | 'project' | 'idea' | 'concept';

const ENTITY_DIRS: Record<EntityType, string> = {
  person: 'people',
  company: 'companies',
  project: 'projects',
  idea: 'ideas',
  concept: 'concepts',
};

interface Provenance {
  conversation_ids: string[];
  titles: string[];
  date_range: { start: string; end: string };
}

interface DeduplicatedEntity {
  name: string;
  entity_type: EntityType;
  description: string;
  key_facts: string;
  confidence: number;
  provenance: Provenance;
  extraction_count: number;
}

interface TimelineEvent {
  date: string;
  entity_name: string;
  entity_type: EntityType;
  description: string;
  provenance?: Provenance;
}

function deduplicateEntities(rows: any[]): DeduplicatedEntity[] {
  const map = new Map<string, DeduplicatedEntity>();

  for (const row of rows) {
    const key = `${row.entity_type}::${(row.name || '').toLowerCase().trim()}`;
    const provenance: Provenance = row.provenance ? JSON.parse(row.provenance) : {
      conversation_ids: [],
      titles: [],
      date_range: { start: '', end: '' },
    };

    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        name: row.name,
        entity_type: row.entity_type as EntityType,
        description: row.description || '',
        key_facts: row.key_facts || '',
        confidence: row.confidence || 0.8,
        provenance,
        extraction_count: 1,
      });
    } else {
      existing.extraction_count++;
      if ((row.confidence || 0.8) > existing.confidence) {
        existing.description = row.description || existing.description;
        existing.key_facts = row.key_facts || existing.key_facts;
        existing.confidence = row.confidence || 0.8;
      }
      const existingConvIds = new Set(existing.provenance.conversation_ids);
      for (const cid of provenance.conversation_ids) {
        if (!existingConvIds.has(cid)) existing.provenance.conversation_ids.push(cid);
      }
      const existingTitles = new Set(existing.provenance.titles);
      for (const t of provenance.titles) {
        if (!existingTitles.has(t)) existing.provenance.titles.push(t);
      }
    }
  }

  return Array.from(map.values());
}

function getEventsForEntity(events: TimelineEvent[], name: string): TimelineEvent[] {
  const normalized = name.toLowerCase().trim();
  const words = normalized.split(/\s+/);
  return events.filter(e => {
    const eName = (e.entity_name || '').toLowerCase().trim();
    if (eName === normalized) return true;
    if (eName.includes(normalized) || normalized.includes(eName)) return true;
    if (words.length >= 2 && words.every(w => eName.includes(w))) return true;
    return false;
  });
}

function formatTimelineLines(events: TimelineEvent[]): string[] {
  if (events.length === 0) return [];
  return events
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(e => `- **${e.date.slice(0, 10)}** — ${e.description}`);
}

export function materializeFromDb(db: Database): StructuredPage[] {
  const entityRows = db.query('SELECT * FROM extracted_entities').all() as any[];
  const eventRows = db.query('SELECT data FROM extracted_events').all() as any[];

  const events: TimelineEvent[] = eventRows.map(r => {
    try { return JSON.parse(r.data); } catch { return null; }
  }).filter(Boolean);

  const entities = deduplicateEntities(entityRows);
  const pages: StructuredPage[] = [];

  for (const entity of entities) {
    if (!entity.name?.trim()) continue;
    const dir = ENTITY_DIRS[entity.entity_type];
    if (!dir) continue;

    const slug = slugify(entity.name);
    if (!slug) continue;

    const entityEvents = getEventsForEntity(events, entity.name);
    const timelineLines = formatTimelineLines(entityEvents);

    const displayText = entity.description || entity.key_facts || 'Identified from ChatGPT conversations.';

    const bodyLines: string[] = [displayText, ''];

    if (timelineLines.length > 0) {
      bodyLines.push('<!-- timeline -->', '', ...timelineLines, '');
    }

    const body = bodyLines.join('\n').trim();

    const tags: string[] = [entity.entity_type, 'chatgpt-source'];

    const frontmatter: Record<string, unknown> = {
      type: entity.entity_type,
      canonical_name: entity.name,
      slug: `${dir}/${slug}`,
      source: 'chatgpt-archive',
      confidence: entity.confidence,
      extraction_count: entity.extraction_count,
      conversation_count: entity.provenance.conversation_ids.length,
    };

    pages.push({
      slug: `${dir}/${slug}`,
      title: entity.name,
      body,
      tags,
      links: [],
      frontmatter,
    });
  }

  return pages;
}

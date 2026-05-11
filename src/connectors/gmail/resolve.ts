import { Database } from 'bun:sqlite';
import { ensureSchema } from './extract.ts';
import { slugify } from '../../core/utils.ts';

type DeepEntityType = 'person' | 'company' | 'project';

// ── Name Normalization ──

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b[a-z]\.\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function emailDomain(email: string): string {
  return email.split('@')[1] || '';
}

function normalizeForAlias(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// ── Company Alias Map ──

export const COMPANY_ALIAS_MAP: Record<string, { canonical: string; aliases: string[]; domains: string[] }> = {
  ownlocal: {
    canonical: 'OwnLocal',
    aliases: ['ownlocal', 'own local', 'seeing interactive', 'seeinginteractive'],
    domains: ['ownlocal.com', 'seeinginteractive.com'],
  },
  howdy: {
    canonical: 'Howdy',
    aliases: ['howdy', 'austin software', 'austinsoftware'],
    domains: ['howdy.com', 'austinsoftware.com'],
  },
};

function lookupCompanyByAlias(name: string, domains: string[]): { canonical: string; key: string } | null {
  const norm = normalizeForAlias(name || '');
  for (const [key, entry] of Object.entries(COMPANY_ALIAS_MAP)) {
    if (entry.aliases.some(a => normalizeForAlias(a) === norm)) return { canonical: entry.canonical, key };
    if (domains.some(d => entry.domains.includes(d.toLowerCase()))) return { canonical: entry.canonical, key };
  }
  return null;
}

// ── Types ──

interface FactRow {
  id: number;
  thread_id: string;
  message_id: string | null;
  fact_type: string;
  entity_name: string | null;
  entity_emails: string[];
  fact_data: Record<string, unknown>;
}

interface Cluster {
  type: DeepEntityType;
  canonical: string;
  aliases: Set<string>;
  emails: Set<string>;
  domains: Set<string>;
  factIds: number[];
  threadIds: Set<string>;
  eventCount: number;
}

interface ResolvedDeepEntity {
  type: DeepEntityType;
  canonical_name: string;
  canonical_slug: string;
  aliases: string[];
  emails: string[];
  domains: string[];
  source_facts: number[];
  thread_count: number;
  event_count: number;
}

// ── Name Similarity ──

export function namesLikelySamePerson(a: string, b: string): boolean {
  const stripSuffix = (s: string) => s.replace(/[,.]?\s+(jr|sr|ii|iii|iv|v|esq|phd|md)\.?$/i, '');
  const norm = (s: string) => stripSuffix(
    s.toLowerCase()
      .replace(/\b[a-z]\.\s*/g, '')
      .replace(/[,.]/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
  const ta = norm(a).split(' ').filter(Boolean);
  const tb = norm(b).split(' ').filter(Boolean);
  if (ta.length < 2 || tb.length < 2) return false;
  if (ta[0] !== tb[0]) return false;
  if (ta[ta.length - 1] !== tb[tb.length - 1]) return false;
  return true;
}

function clusterToResolved(cluster: Cluster): ResolvedDeepEntity {
  return {
    type: cluster.type,
    canonical_name: cluster.canonical,
    canonical_slug: slugify(cluster.canonical),
    aliases: [...cluster.aliases].filter(a => a && a !== cluster.canonical),
    emails: [...cluster.emails].sort(),
    domains: [...cluster.domains].sort(),
    source_facts: cluster.factIds,
    thread_count: cluster.threadIds.size,
    event_count: cluster.eventCount,
  };
}

// ── People Resolution ──

export function resolvePeople(facts: FactRow[], events: FactRow[]): Cluster[] {
  const emailIndex = new Map<string, number>();
  const nameIndex = new Map<string, number>();
  const clusters: Cluster[] = [];

  function newCluster(): number {
    clusters.push({
      type: 'person',
      canonical: '',
      aliases: new Set(),
      emails: new Set(),
      domains: new Set(),
      factIds: [],
      threadIds: new Set(),
      eventCount: 0,
    });
    return clusters.length - 1;
  }

  function unionInto(target: number, source: number): void {
    if (target === source) return;
    const t = clusters[target];
    const s = clusters[source];
    s.aliases.forEach(a => t.aliases.add(a));
    s.emails.forEach(e => { t.emails.add(e); emailIndex.set(e, target); });
    s.domains.forEach(d => t.domains.add(d));
    s.factIds.forEach(id => t.factIds.push(id));
    s.threadIds.forEach(id => t.threadIds.add(id));
    t.eventCount += s.eventCount;
    for (const [name, idx] of nameIndex.entries()) {
      if (idx === source) nameIndex.set(name, target);
    }
    clusters[source] = { ...s, factIds: [], emails: new Set(), domains: new Set(), threadIds: new Set(), aliases: new Set(), eventCount: 0, canonical: '__merged__' };
  }

  for (const f of facts) {
    const emails = (f.entity_emails || []).map(e => e.toLowerCase()).filter(Boolean);
    const name = (f.entity_name || '').trim();
    const normalized = normalizeName(name);

    let target = -1;
    for (const e of emails) {
      const idx = emailIndex.get(e);
      if (idx !== undefined) {
        if (target === -1) target = idx;
        else unionInto(target, idx);
      }
    }
    if (target === -1 && emails.length === 0 && normalized.length > 3) {
      const nameIdx = nameIndex.get(normalized);
      if (nameIdx !== undefined) target = nameIdx;
    }
    if (target === -1) target = newCluster();

    const cluster = clusters[target];
    cluster.factIds.push(f.id);
    cluster.threadIds.add(f.thread_id);
    if (name) cluster.aliases.add(name);
    for (const e of emails) {
      cluster.emails.add(e);
      emailIndex.set(e, target);
      const dom = emailDomain(e);
      if (dom) cluster.domains.add(dom);
    }
    if (emails.length === 0 && normalized.length > 3) {
      nameIndex.set(normalized, target);
    }
  }

  // Pick canonical name
  const aliasCounts = new Map<number, Map<string, number>>();
  for (const f of facts) {
    const emails = (f.entity_emails || []).map(e => e.toLowerCase()).filter(Boolean);
    const name = (f.entity_name || '').trim();
    if (!name) continue;
    let target = -1;
    for (const e of emails) { const idx = emailIndex.get(e); if (idx !== undefined) { target = idx; break; } }
    if (target === -1) {
      const norm = normalizeName(name);
      const idx = nameIndex.get(norm);
      if (idx !== undefined) target = idx;
    }
    if (target === -1) continue;
    if (!aliasCounts.has(target)) aliasCounts.set(target, new Map());
    const m = aliasCounts.get(target)!;
    m.set(name, (m.get(name) || 0) + 1);
  }
  for (let i = 0; i < clusters.length; i++) {
    if (clusters[i].canonical === '__merged__') continue;
    const counts = aliasCounts.get(i);
    if (counts && counts.size > 0) {
      clusters[i].canonical = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    } else {
      clusters[i].canonical = clusters[i].emails.values().next().value || '(unknown)';
    }
  }

  // Attribute events by email
  for (const ev of events) {
    const emails = (ev.entity_emails || []).map(e => e.toLowerCase()).filter(Boolean);
    let target = -1;
    for (const e of emails) {
      const idx = emailIndex.get(e);
      if (idx !== undefined) { target = idx; break; }
    }
    if (target === -1) continue;
    clusters[target].eventCount++;
    clusters[target].factIds.push(ev.id);
    clusters[target].threadIds.add(ev.thread_id);
  }

  // Patch 1: name-similarity merge across email clusters
  function lastTokenOf(name: string): string {
    const stripped = name.toLowerCase()
      .replace(/[,.]?\s+(jr|sr|ii|iii|iv|v|esq|phd|md)\.?$/i, '')
      .replace(/\b[a-z]\.\s*/g, '')
      .replace(/[,.]/g, '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    return stripped[stripped.length - 1] || '';
  }

  const lastNameCount = new Map<string, number>();
  for (const c of clusters) {
    if (c.canonical === '__merged__') continue;
    const lt = lastTokenOf(c.canonical);
    if (lt) lastNameCount.set(lt, (lastNameCount.get(lt) || 0) + 1);
  }

  let didMerge = true;
  while (didMerge) {
    didMerge = false;
    outer:
    for (let i = 0; i < clusters.length; i++) {
      if (clusters[i].canonical === '__merged__') continue;
      for (let j = i + 1; j < clusters.length; j++) {
        if (clusters[j].canonical === '__merged__') continue;
        if (!namesLikelySamePerson(clusters[i].canonical, clusters[j].canonical)) continue;

        const lt = lastTokenOf(clusters[i].canonical);
        const isUniqueLastName = lt && (lastNameCount.get(lt) || 0) <= 2;
        const sharedDomain = [...clusters[i].domains].some(d => clusters[j].domains.has(d));
        const sharedThread = [...clusters[i].threadIds].some(t => clusters[j].threadIds.has(t));

        if (sharedDomain || sharedThread || isUniqueLastName) {
          const targetIdx = clusters[i].factIds.length >= clusters[j].factIds.length ? i : j;
          const sourceIdx = targetIdx === i ? j : i;
          unionInto(targetIdx, sourceIdx);
          if (lt) lastNameCount.set(lt, Math.max(0, (lastNameCount.get(lt) || 1) - 1));
          didMerge = true;
          break outer;
        }
      }
    }
  }

  return clusters.filter(c => c.canonical !== '__merged__');
}

// ── Company Resolution ──

export function resolveCompanies(facts: FactRow[]): Cluster[] {
  const aliasKeyToIndex = new Map<string, number>();
  const domainIndex = new Map<string, number>();
  const nameIndex = new Map<string, number>();
  const clusters: Cluster[] = [];

  const newCluster = (): number => {
    clusters.push({
      type: 'company',
      canonical: '',
      aliases: new Set(),
      emails: new Set(),
      domains: new Set(),
      factIds: [],
      threadIds: new Set(),
      eventCount: 0,
    });
    return clusters.length - 1;
  };

  for (const f of facts) {
    const name = (f.entity_name || '').trim();
    const fdDomain = typeof (f.fact_data as any)?.domain === 'string' ? ((f.fact_data as any).domain as string).toLowerCase() : '';
    const emailDomains = (f.entity_emails || [])
      .map(e => emailDomain(e.toLowerCase()))
      .filter(Boolean);
    const allDomains = [fdDomain, ...emailDomains].filter(Boolean) as string[];

    const primed = lookupCompanyByAlias(name, allDomains);
    let target = -1;
    if (primed) {
      const existing = aliasKeyToIndex.get(primed.key);
      if (existing !== undefined) target = existing;
      else {
        target = newCluster();
        aliasKeyToIndex.set(primed.key, target);
        clusters[target].canonical = primed.canonical;
        for (const d of COMPANY_ALIAS_MAP[primed.key].domains) {
          clusters[target].domains.add(d);
          domainIndex.set(d, target);
        }
        for (const a of COMPANY_ALIAS_MAP[primed.key].aliases) {
          clusters[target].aliases.add(a);
        }
      }
    }

    if (target === -1) {
      for (const d of allDomains) {
        const idx = domainIndex.get(d);
        if (idx !== undefined) { target = idx; break; }
      }
    }

    if (target === -1 && allDomains.length === 0) {
      const norm = normalizeForAlias(name);
      if (norm.length > 2) {
        const idx = nameIndex.get(norm);
        if (idx !== undefined) target = idx;
      }
    }

    if (target === -1) target = newCluster();

    const cluster = clusters[target];
    cluster.factIds.push(f.id);
    cluster.threadIds.add(f.thread_id);
    if (name) cluster.aliases.add(name);
    for (const d of allDomains) {
      cluster.domains.add(d);
      domainIndex.set(d, target);
    }
    if (allDomains.length === 0 && name) {
      nameIndex.set(normalizeForAlias(name), target);
    }
  }

  for (let i = 0; i < clusters.length; i++) {
    if (clusters[i].canonical) continue;
    clusters[i].canonical = clusters[i].aliases.size > 0
      ? [...clusters[i].aliases][0]
      : (clusters[i].domains.size > 0 ? [...clusters[i].domains][0] : '(unknown)');
  }

  return clusters;
}

// ── Project Resolution ──

export function resolveProjects(facts: FactRow[]): Cluster[] {
  const nameIndex = new Map<string, number>();
  const clusters: Cluster[] = [];

  const newCluster = (): number => {
    clusters.push({
      type: 'project',
      canonical: '',
      aliases: new Set(),
      emails: new Set(),
      domains: new Set(),
      factIds: [],
      threadIds: new Set(),
      eventCount: 0,
    });
    return clusters.length - 1;
  };

  for (const f of facts) {
    const name = (f.entity_name || '').trim();
    if (!name) continue;
    const norm = normalizeForAlias(name);
    let target = nameIndex.get(norm);
    if (target === undefined) {
      target = newCluster();
      nameIndex.set(norm, target);
    }
    const cluster = clusters[target];
    cluster.factIds.push(f.id);
    cluster.threadIds.add(f.thread_id);
    cluster.aliases.add(name);
    if (!cluster.canonical) cluster.canonical = name;
    const participants = Array.isArray((f.fact_data as any)?.participants)
      ? ((f.fact_data as any).participants as string[])
      : [];
    for (const p of participants) {
      if (p && p.includes('@')) cluster.emails.add(p.toLowerCase());
    }
  }

  let merged = true;
  while (merged) {
    merged = false;
    outer:
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        if (clusters[i].canonical === '__merged__' || clusters[j].canonical === '__merged__') continue;
        let overlap = false;
        for (const e of clusters[j].emails) {
          if (clusters[i].emails.has(e)) { overlap = true; break; }
        }
        if (overlap) {
          clusters[j].aliases.forEach(a => clusters[i].aliases.add(a));
          clusters[j].emails.forEach(e => clusters[i].emails.add(e));
          clusters[j].factIds.forEach(id => clusters[i].factIds.push(id));
          clusters[j].threadIds.forEach(id => clusters[i].threadIds.add(id));
          clusters[i].eventCount += clusters[j].eventCount;
          clusters[j].canonical = '__merged__';
          merged = true;
          break outer;
        }
      }
    }
  }

  return clusters.filter(c => c.canonical !== '__merged__');
}

// ── Event Attribution ──

export function attributeEventsByThread(eventFacts: FactRow[], clusters: Cluster[]): void {
  const threadToClusters = new Map<string, Cluster[]>();
  for (const c of clusters) {
    for (const tid of c.threadIds) {
      if (!threadToClusters.has(tid)) threadToClusters.set(tid, []);
      threadToClusters.get(tid)!.push(c);
    }
  }
  const seen = new WeakMap<Cluster, Set<number>>();
  for (const c of clusters) {
    seen.set(c, new Set(c.factIds.filter(id => eventFacts.some(e => e.id === id))));
  }
  for (const ev of eventFacts) {
    const matching = threadToClusters.get(ev.thread_id) || [];
    for (const c of matching) {
      const already = seen.get(c)!;
      if (already.has(ev.id)) continue;
      already.add(ev.id);
      c.eventCount++;
      c.factIds.push(ev.id);
    }
  }
}

// ── Main Resolution Entry Point ──

export function resolveDeepEntities(
  db: Database,
  options: { json?: boolean } = {},
): { people: number; companies: number; projects: number } {
  ensureSchema(db);

  // Idempotent: clear prior resolutions
  db.exec('DELETE FROM entities_resolved');

  const allFacts = db.query(`
    SELECT id, thread_id, message_id, fact_type, entity_name, entity_emails, fact_data
      FROM extracted_facts
  `).all() as any[];

  const parsed: FactRow[] = allFacts.map(r => ({
    id: r.id,
    thread_id: r.thread_id,
    message_id: r.message_id,
    fact_type: r.fact_type,
    entity_name: r.entity_name,
    entity_emails: r.entity_emails ? JSON.parse(r.entity_emails) : [],
    fact_data: r.fact_data ? JSON.parse(r.fact_data) : {},
  }));

  const personFacts = parsed.filter(f => f.fact_type === 'person_mention');
  const companyFacts = parsed.filter(f => f.fact_type === 'company_mention');
  const projectFacts = parsed.filter(f => f.fact_type === 'project_mention');
  const eventFacts = parsed.filter(f => f.fact_type === 'event');

  const peopleClusters = resolvePeople(personFacts, eventFacts);
  const companyClusters = resolveCompanies(companyFacts);
  const projectClusters = resolveProjects(projectFacts);

  attributeEventsByThread(eventFacts, [...peopleClusters, ...companyClusters, ...projectClusters]);

  const insert = db.prepare(`
    INSERT INTO entities_resolved
      (type, canonical_name, canonical_slug, aliases, emails, domains,
       source_facts, thread_count, event_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const now = new Date().toISOString();

  const usedSlugs = new Set<string>();
  const persistCluster = (c: Cluster) => {
    const r = clusterToResolved(c);
    let slug = r.canonical_slug || `unnamed-${c.factIds[0]}`;
    if (usedSlugs.has(slug)) {
      let n = 2;
      while (usedSlugs.has(`${slug}-${n}`)) n++;
      slug = `${slug}-${n}`;
    }
    usedSlugs.add(slug);
    insert.run(
      r.type,
      r.canonical_name,
      slug,
      JSON.stringify(r.aliases),
      JSON.stringify(r.emails),
      JSON.stringify(r.domains),
      JSON.stringify(r.source_facts),
      r.thread_count,
      r.event_count,
      now,
    );
  };

  const tx = db.transaction(() => {
    for (const c of peopleClusters) persistCluster(c);
    for (const c of companyClusters) persistCluster(c);
    for (const c of projectClusters) persistCluster(c);
  });
  tx();

  return {
    people: peopleClusters.length,
    companies: companyClusters.length,
    projects: projectClusters.length,
  };
}

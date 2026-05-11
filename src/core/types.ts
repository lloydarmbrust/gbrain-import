import type { Database } from 'bun:sqlite';

// ── Output types ──

export interface StructuredPage {
  slug: string;
  title: string;
  body: string;
  tags: string[];
  links: string[];
  frontmatter: Record<string, unknown>;
}

// ── Connector interface ──

export interface ExtractBatch {
  batchId: string;
  prompt: string;
  threadIds: string[];
  estimatedTokens: number;
}

export interface Connector {
  name: string;
  detect(path: string): boolean;
  index(path: string, db: Database, opts?: IndexOptions): Promise<void>;
  extract(db: Database): AsyncGenerator<ExtractBatch>;
  resolve(db: Database): Promise<void>;
  materialize(db: Database): StructuredPage[];
}

export interface IndexOptions {
  account?: string;
  quiet?: boolean;
}

// ── OutputAdapter interface ──

export interface OutputAdapter {
  write(pages: StructuredPage[]): Promise<void>;
}

// ── CLI Options ──

export interface ImportOptions {
  input: string;
  connector?: string;
  adapter?: 'gbrain' | 'obsidian';
  vault?: string;
  account?: string;
  workspace?: string;
  api?: boolean;
  dryRun?: boolean;
  quiet?: boolean;
  json?: boolean;
  model?: string;
  concurrency?: number;
}

// ── Shared batch types (SQLite-backed) ──

export type BatchStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

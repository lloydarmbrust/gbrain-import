export interface Participant {
  name: string;
  email: string;
}

export interface ExtractedPerson {
  name: string;
  emails: string[];
  role: string | null;
  company: string | null;
  relationship: string | null;
  key_context: string;
  confidence: number;
}

export interface ExtractedCompany {
  name: string;
  domain: string | null;
  relationship: string | null;
  key_facts: string;
  confidence: number;
}

export interface ExtractedProject {
  name: string;
  description: string;
  stage: 'active' | 'completed' | 'abandoned' | 'idea-stage';
  participants: string[];
  date_range: { start: string; end: string | null };
  confidence: number;
}

export interface ExtractedIdea {
  name: string;
  thesis: string;
  status: 'explored' | 'abandoned' | 'evolved-into-project' | 'recurring';
  why_it_matters: string;
  confidence: number;
}

export interface ExtractedConcept {
  name: string;
  explanation: string;
  where_it_shows_up: string[];
  evidence: string[];
  confidence: number;
}

export interface TimelineEvent {
  date: string;
  entity_name: string;
  entity_type: string;
  description: string;
}

export interface ExtractionResult {
  people: ExtractedPerson[];
  companies: ExtractedCompany[];
  projects: ExtractedProject[];
  ideas?: ExtractedIdea[];
  concepts?: ExtractedConcept[];
  events: TimelineEvent[];
}

export type BatchStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface Batch {
  batch_id: number;
  thread_ids: string;
  status: BatchStatus;
  estimated_tokens: number;
  error: string | null;
  created_at: string;
  completed_at: string | null;
}

export type FactType =
  | 'person_mention'
  | 'company_mention'
  | 'project_mention'
  | 'decision'
  | 'commitment'
  | 'quote'
  | 'event';

export interface ExtractedFact {
  thread_id: string;
  message_id: string | null;
  fact_type: FactType;
  entity_name: string | null;
  entity_emails: string[];
  data: Record<string, unknown>;
  source_quote: string;
  confidence: number;
}

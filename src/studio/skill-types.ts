import type { AgentFilter, AgentProvider } from '../data/agents';

export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  scope: string;
  relativePath: string;
  editable: boolean;
  archived: boolean;
  valid: boolean;
  agents?: AgentProvider[];
}

export interface SkillDocument extends SkillSummary {
  markdown: string;
  revision: string;
}

export const skillEvidenceSignals = {
  'skill-file-read': 'Skill file read',
  'skill-selected': 'Attached skill',
  'skill-executed': 'Verified execution',
} as const;
export type SkillEvidenceSignal = keyof typeof skillEvidenceSignals;
export type SkillActivitySource = 'all' | SkillEvidenceSignal;
export type SkillOutcome = 'success' | 'partial' | 'failed';

export interface SkillActivityRow {
  id: string;
  provider?: AgentProvider;
  skillId: string;
  skillName: string;
  day: string;
  at: number | null;
  threadId: string | null;
  threadTitle: string | null;
  turnId: string | null;
  signal: SkillEvidenceSignal;
  method: string;
  outcome: SkillOutcome | null;
}

export interface ActivityReport {
  agent?: AgentFilter;
  start: string;
  end: string;
  total: number;
  activeSkills: number;
  bySignal: Record<SkillEvidenceSignal, number>;
  byProvider?: Record<AgentProvider, number>;
  days: { date: string; count: number }[];
  ranking: { id: string; name: string; count: number; lastDate: string }[];
  lastSync: { at: string; files: number; limited: boolean } | null;
  automatic: boolean;
  intervalSeconds: number;
  log: { rows: SkillActivityRow[]; total: number; page: number; pageSize: number };
}

export interface WorkshopState {
  provider: string;
  skills: SkillSummary[];
  activity: ActivityReport;
}

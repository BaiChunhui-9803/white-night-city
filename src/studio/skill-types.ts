export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  scope: string;
  relativePath: string;
  editable: boolean;
  archived: boolean;
  valid: boolean;
}

export interface SkillDocument extends SkillSummary {
  markdown: string;
  revision: string;
}

export interface ActivityReport {
  start: string;
  end: string;
  total: number;
  activeSkills: number;
  days: { date: string; count: number }[];
  ranking: { id: string; name: string; count: number; lastDate: string }[];
  lastSync: { at: string; files: number; limited: boolean } | null;
}

export interface WorkshopState {
  provider: string;
  skills: SkillSummary[];
  activity: ActivityReport;
}

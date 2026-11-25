import type { BiweeklyPeriod } from './biweekly.ts';
import type { ConstructionStage } from './interiors.ts';

export const reportFormats = ['tex', 'pdf', 'png'] as const;
export type ReportFormat = typeof reportFormats[number];
export const reportScopes = {
  agenda: 'Up to 40 non-archived plans dated in the selected period, with titles and status',
  codex: 'Period totals by category for time, exchanges and tokens across agents',
  training: 'Saved training session counts and duration by activity',
  contributions: 'Daily GitHub contribution counts from the saved calendar',
  repositories: 'Up to 16 public repositories, with recent push dates',
  biweekly: 'Period dates and totals for agent activity and companion growth',
  'skill-activity': 'Up to 24 skills ranked by detected activity in the selected period',
  roadmaps: 'Up to 16 recent roadmap titles, categories, revisions and edit times',
} as const;
export type ReportSource = keyof typeof reportScopes;

export const dispatchActivityTargets = {
  attendance: '[data-attendance]',
  contributions: '[data-git-activity]',
  codex: '[data-codex-heading]',
  focus: '.work-mix',
  timeline: '.work-timeline-details',
  tasks: '[data-dispatch-task-list]',
} as const;

export interface RouteUpdate { at: number; label: string }
export interface RegisteredRoute {
  id: string;
  parent?: string;
  title: string;
  href: string;
  kind: 'District' | 'Building' | 'Floor' | 'Room' | 'Module' | 'Page';
  stage?: ConstructionStage;
  access?: 'Local' | 'External';
  updated?: RouteUpdate;
  report?: ReportSource;
  nativeFormats?: string[];
  relayScope?: string;
}
export interface ModuleCatalog { routes: RegisteredRoute[]; periods: BiweeklyPeriod[] }
export interface ReportSection {
  title: string;
  route: string;
  scope: string;
  columns: string[];
  rows: string[][];
  note?: string;
  updated?: RouteUpdate;
  widths?: number[];
  paragraphs?: string[];
  figure?: { image: Blob; caption?: string };
}
export interface ModuleReport { generatedAt: number; period: BiweeklyPeriod; sections: ReportSection[] }

const reportTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
export const formatReportTime = (at: number) => reportTime.format(at);

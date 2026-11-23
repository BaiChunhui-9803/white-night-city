import type { ReportSection } from './module-catalog.ts';

export type RelayKind = 'Attendance' | 'Codex activity' | 'Git activity' | 'Roadmap' | 'Note' | 'Image' | 'Table';
export type RelayAttachment = { name: string; blob: Blob };
export interface RelayCapture {
  kind: RelayKind;
  title: string;
  detail: string;
  sections: ReportSection[];
  attachments?: RelayAttachment[];
}
export interface RelayResource extends RelayCapture { id: string; capturedAt: number }
export interface RelayDraft { title: string; items: RelayResource[]; updatedAt: number }

export const relayDragType = 'application/x-white-night-resource';

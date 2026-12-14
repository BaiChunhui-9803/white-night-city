import type { CityPlace, PlaceId } from './world';
import { buildingIdForSlug, buildingSlug } from './building-addresses.ts';

export const constructionLabels = {
  planned: 'Planned',
  construction: 'Under construction',
  complete: 'Complete',
} as const;
export type ConstructionStage = keyof typeof constructionLabels;
export const MAX_BASEMENT_FLOORS = 99;

export interface Photo {
  url: string;
  alt: string;
}
export interface TimelineEntry {
  id: number;
  date: string;
  title: string;
  text: string;
  photos: Photo[];
}
export interface Room {
  slug: string;
  title: string;
  description: string;
  kind: 'record' | 'timeline' | 'skills' | 'agency' | 'authorization' | 'biweekly' | 'module-catalog' | 'network' | 'camera' | 'mail-bridge' | 'companion' | 'experiment-console' | 'roadmaps' | 'report-builder' | 'draft-workbench' | 'polish-workbench' | 'reserved';
  entries: TimelineEntry[];
  stage: ConstructionStage;
}
export interface Floor {
  slug: string;
  level: number;
  title: string;
  description: string;
  rooms: Room[];
  reserved?: boolean;
  stage: ConstructionStage;
}
export interface CityRecord extends CityPlace {
  floors: Floor[];
  stage: ConstructionStage;
  layout: 'basement' | 'board';
}
export interface ScenePath {
  building: PlaceId;
  floor?: string;
  room?: string;
}

export const mailBridgeScene = { building: 'about', floor: 'records', room: 'mailbox' } as const;
export const networkScene = { building: 'creations', floor: 'network', room: 'monitor' } as const;
export const cameraScene = { building: 'creations', floor: 'network', room: 'camera' } as const;
export const agencyScene = { building: 'creations', floor: 'services', room: 'agency' } as const;
export const authorizationScene = { building: 'creations', floor: 'services', room: 'authorization' } as const;
export const biweeklyScene = { building: 'creations', floor: 'services', room: 'biweekly' } as const;
export const moduleCatalogScene = { building: 'creations', floor: 'services', room: 'modules' } as const;
export const panelScene = { building: 'projects', floor: 'records', room: 'archive' } as const;
export const companionScene = { building: 'links', floor: 'records', room: 'companion' } as const;
export const roadmapScene = { building: 'writing', floor: 'planning', room: 'roadmaps' } as const;
export const reportBuilderScene = { ...roadmapScene, room: 'reports' } as const;
export const draftWorkbenchScene = { building: 'writing', floor: 'polishing', room: 'drafting' } as const;
export const polishWorkbenchScene = { building: 'writing', floor: 'polishing', room: 'workbench' } as const;
export const entryScene = (building: PlaceId): ScenePath => building === companionScene.building
  ? companionScene
  : building === mailBridgeScene.building
    ? mailBridgeScene
    : { building };
export const sceneHash = (path: ScenePath) => '#' + [buildingSlug(path.building), path.floor, path.room].filter(Boolean).join('/');

export function parseSceneHash(hash: string): ScenePath | null {
  const [slug, floor, room, extra] = hash.replace(/^#/, '').replace(/\/+$/, '').split('/');
  const building = buildingIdForSlug(slug);
  if (!building || extra !== undefined || (!floor && room)) return null;
  if (!floor) return entryScene(building);
  if (building === mailBridgeScene.building && !room && (floor === 'mail' || floor === mailBridgeScene.room)) return mailBridgeScene;
  if (building === networkScene.building && (floor === 'records' || floor === networkScene.floor)) {
    if (!room) return { building, floor: networkScene.floor };
    if (room === 'archive' || room === 'network' || room === networkScene.room) return networkScene;
    if (room === cameraScene.room) return cameraScene;
    return { building, floor: networkScene.floor, room };
  }
  if (building === agencyScene.building && floor === 'skills' && room === agencyScene.room) return agencyScene;
  if (building === agencyScene.building && floor === 'skills' && room === 'antigravity') return { building, floor, room: 'codex' };
  if (building === panelScene.building && floor === panelScene.floor && room === 'panel') return panelScene;
  if (building === polishWorkbenchScene.building && floor === 'drafting') {
    if (!room) return { building, floor: polishWorkbenchScene.floor };
    if (room === 'workbench' || room === draftWorkbenchScene.room) return draftWorkbenchScene;
    return { building, floor: polishWorkbenchScene.floor, room };
  }
  return room ? { building, floor, room } : { building, floor };
}

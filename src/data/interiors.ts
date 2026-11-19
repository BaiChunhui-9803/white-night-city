import type { CityPlace, PlaceId } from './world';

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
  kind: 'record' | 'timeline' | 'skills' | 'agency' | 'reserved';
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

export const agencyScene = { building: 'creations', floor: 'services', room: 'agency' } as const;
export const sceneHash = (path: ScenePath) => '#' + [path.building, path.floor, path.room].filter(Boolean).join('/');

import type { CityPlace, PlaceId } from './world';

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
  kind: 'record' | 'timeline' | 'skills';
  entries: TimelineEntry[];
}
export interface Floor {
  slug: string;
  level: number;
  title: string;
  description: string;
  rooms: Room[];
}
export interface CityRecord extends CityPlace {
  floors: Floor[];
}
export interface ScenePath {
  building: PlaceId;
  floor?: string;
  room?: string;
}

export const sceneHash = (path: ScenePath) => '#' + [path.building, path.floor, path.room].filter(Boolean).join('/');

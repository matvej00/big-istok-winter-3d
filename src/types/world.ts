export type BuildingStyle = 'house' | 'apt' | 'pub' | 'ind' | 'gar';

export interface BuildingRec {
  id: number;
  /** Footprint vertices [x, z] in local meters relative to Main Square */
  p: [number, number][];
  /** Levels (floors) */
  l: number;
  /** Extruded wall height in meters */
  h: number;
  /** Architectural style group */
  s: BuildingStyle;
  /** Raw OSM building tag value */
  t: string;
  /** Optional building name */
  n?: string;
  /** Optional street + house number */
  a?: string;
  /** Optional OSM roof:shape */
  rs?: string;
}

export interface RoadRec {
  k: string;
  w: number;
  p: [number, number][];
  n?: string;
  br?: number;
}

export interface RailRec {
  p: [number, number][];
  s?: string;
}

export interface WaterRec {
  poly: boolean;
  w: number;
  p: [number, number][];
}

export interface LanduseRec {
  k: string;
  p: [number, number][];
  n?: string;
}

export interface PoiRec {
  x: number;
  z: number;
  k: string;
  n: string;
}

export interface ChunkData {
  b: BuildingRec[];
  r: RoadRec[];
  rw: RailRec[];
  w: WaterRec[];
  l: LanduseRec[];
  p: PoiRec[];
}

export interface HeightmapMeta {
  file: string;
  width: number;
  height: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minH: number;
  maxH: number;
  originElevASL: number;
}

export interface LandmarkMeta {
  id: 'square' | 'church' | 'babushkina' | 'kooperativnaya' | 'park';
  name: string;
  subtitle: string;
  x: number;
  z: number;
  spawnX: number;
  spawnZ: number;
  spawnYaw: number;
  osm: string[];
  detail?: Record<string, { x: number; z: number; ang?: number }>;
}

export interface ChunkIndexEntry {
  cx: number;
  cz: number;
  nb: number;
  nr: number;
  sz: number;
}

export interface WorldManifest {
  name: string;
  osmRelation: number;
  origin: { lat: number; lon: number; cosLat: number };
  chunkSize: number;
  heightmap: HeightmapMeta;
  stats: Record<string, number>;
  landmarks: LandmarkMeta[];
  namedStreets: string[];
  chunks: ChunkIndexEntry[];
  races: { id: string; name: string; laps: number; waypoints: [number, number][] }[];
}

export interface LodHorizonData {
  /** [cx, cz, w, d, h, rotY, styleIdx, colorIdx] */
  b: [number, number, number, number, number, number, number, number][];
  r: { k: string; w: number; n: string; p: [number, number][] }[];
  w: { poly: boolean; p: [number, number][] }[];
  rail: [number, number][][];
  /** Simplified forest/park polygons for map greenery & distant tree silhouettes */
  woods?: { k: string; p: [number, number][] }[];
  /** Ordered continuous road polylines for living AI traffic */
  traffic?: { name: string; p: [number, number][] }[];
}

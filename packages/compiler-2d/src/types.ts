import type { Issue, Level, Opening, Point, Room } from '@openarch3d/spec';

export type Polygon = Point[];

export interface WallPoly {
  wallId: string;
  polygon: Polygon;
}

export interface Joint {
  at: Point;
  wallIds: string[];
  type: 'L' | 'T' | 'X';
}

/** A dimension end point. Nothing else may be dimensioned, so every value traces to the spec. */
export type Ref = { wall: string; offset: number } | { room: string; vertex: number };

export interface Dim {
  from: Ref;
  to: Ref;
  value: number;
  unit: 'm';
  chain: number;
}

/** The compiled geometry of one level. Every later compiler reads this, never the raw spec. */
export interface Layout2D {
  specId: string;
  level: Level;
  wallPolys: WallPoly[];
  joints: Joint[];
  rooms: Room[];
  /** Enclosed spaces no program room matched. */
  unassigned: Polygon[];
  openings: Opening[];
  /** Outer wall faces. Used for gross area. */
  footprint: Polygon[];
  issues: Issue[];
}

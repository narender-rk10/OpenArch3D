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

/** A balcony as placed on the plan. */
export interface BalconyPlan {
  balconyId: string;
  wallId: string;
  /** The slab outside the wall: wall-side corners first, then the outer edge. */
  polygon: Polygon;
  /** Unit vector pointing away from the building. */
  outward: Point;
  /** The slab and the wall it stands on, to the wall's centre line, where a person can walk. */
  walkable: Polygon;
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
  /** Balconies outside the footprint. They add no floor area. */
  balconies?: BalconyPlan[];
  issues: Issue[];
  /** Set on a copy of a repeated level (F-154): the level it copies, and how far above it this storey is. */
  copyOf?: { levelId: string; rise: number; storey: number };
}
